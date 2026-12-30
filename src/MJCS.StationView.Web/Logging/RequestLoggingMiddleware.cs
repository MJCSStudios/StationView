using System.Diagnostics;

namespace MJCS.StationView.Web.Logging;

/// <summary>Records request outcomes without storing raw URLs, query strings, or station credentials.</summary>
public sealed class RequestLoggingMiddleware(RequestDelegate next, ILogger<RequestLoggingMiddleware> logger)
{
    /// <summary>Logs request timing, failures, and client disconnects around the remaining pipeline.</summary>
    /// <param name="context">The current request context.</param>
    public async Task InvokeAsync(HttpContext context)
    {
        long start = Stopwatch.GetTimestamp();
        // A route template is safe even when old firmware embeds credentials directly in the path.
        string route = (context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText ?? "unmatched";
        using IDisposable? scope = logger.BeginScope(new Dictionary<string, object>
        {
            ["RequestId"] = context.TraceIdentifier,
            ["Route"] = route
        });
        try
        {
            await next(context);
            double elapsed = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            LogLevel level = context.Response.StatusCode >= 500 ? LogLevel.Error
                : context.Response.StatusCode >= 400 || elapsed >= 1000 ? LogLevel.Warning : LogLevel.Debug;
            logger.Log(level, "HTTP {Method} {Route} returned {StatusCode} in {ElapsedMilliseconds} ms",
                context.Request.Method, route, context.Response.StatusCode, elapsed);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            logger.LogDebug("HTTP {Method} {Route} canceled by client", context.Request.Method, route);
            throw;
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "HTTP {Method} {Route} failed after {ElapsedMilliseconds} ms",
                context.Request.Method, route, Stopwatch.GetElapsedTime(start).TotalMilliseconds);
            throw;
        }
    }
}