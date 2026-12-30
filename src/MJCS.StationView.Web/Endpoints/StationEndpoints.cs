using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Primitives;
using MJCS.StationView.Models.Weather;
using MJCS.StationView.Persistence;
using System.Globalization;

namespace MJCS.StationView.Web.Endpoints;

/// <summary>Handles weather station uploads in the supported AmbientWeather request formats.</summary>
public static class StationEndpoints
{
    /// <summary>Registers the station's GET and form POST upload route.</summary>
    /// <param name="endpoints">The application's route builder.</param>
    public static void MapStationEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapMethods("/data/report/{**suffix}", ["GET", "POST"], ReceiveReading);
    }

    /// <summary>Validates a station upload and persists the supported measurements.</summary>
    /// <param name="context">The request and connection information for the upload.</param>
    /// <param name="suffix">Optional measurements appended directly to the route by older firmware.</param>
    /// <param name="store">The reading store.</param>
    /// <param name="settings">The station upload configuration.</param>
    /// <param name="loggerFactory">The factory for the station upload logger.</param>
    private static async Task<IResult> ReceiveReading(HttpContext context, string? suffix, WeatherStore store,
        WeatherSettings settings, ILoggerFactory loggerFactory)
    {
        ILogger logger = loggerFactory.CreateLogger("StationUploads");
        if (settings.AllowedStationIp is not null && !settings.AllowedStationIp.Equals(context.Connection.RemoteIpAddress?.MapToIPv6()))
        {
            logger.LogWarning("Rejected station upload from an unconfigured address");
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        }

        HttpRequest request = context.Request;
        Dictionary<string, string> fields = new(StringComparer.OrdinalIgnoreCase);

        // Older firmware appends form-encoded fields directly to the configured path.
        if (!string.IsNullOrEmpty(suffix))
        {
            const string prefix = "/data/report/";
            string? rawTarget = context.Features.GetRequiredFeature<IHttpRequestFeature>().RawTarget;
            string? rawPath = rawTarget?.Split('?', 2)[0];
            string? encodedSuffix = rawPath?.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) == true
                ? rawPath[prefix.Length..] : suffix;
            foreach (KeyValuePair<string, StringValues> field in QueryHelpers.ParseQuery(encodedSuffix.TrimStart('&')))
            {
                fields[field.Key.Trim()] = field.Value.ToString();
            }
        }

        // Apply query fields after the path suffix and form fields last to preserve upload precedence.
        foreach (KeyValuePair<string, StringValues> field in request.Query)
        {
            fields[field.Key.Trim()] = field.Value.ToString();
        }

        if (HttpMethods.IsPost(request.Method))
        {
            if (!request.HasFormContentType)
            {
                logger.LogWarning("Rejected station upload with unsupported content type");
                return Results.StatusCode(StatusCodes.Status415UnsupportedMediaType);
            }

            foreach (KeyValuePair<string, StringValues> field in await request.ReadFormAsync(context.RequestAborted))
            {
                fields[field.Key.Trim()] = field.Value.ToString();
            }
        }

        // Keep the receipt time even if the console clock is invalid or too far ahead.
        long received = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        long? observed = null;
        if (DateTimeOffset.TryParseExact(fields.GetValueOrDefault("dateutc"),
            ["yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd'T'HH:mm:ss'Z'"], CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out DateTimeOffset stationTime)
            && stationTime.Year >= 2020 && stationTime.ToUnixTimeSeconds() <= received + 300)
        {
            observed = stationTime.ToUnixTimeSeconds();
        }

        Dictionary<string, double> metrics = [];
        foreach (KeyValuePair<string, string> field in fields)
        {
            string name = field.Key;
            string value = field.Value;
            // Only retain sensor fields. The protocol can also carry a MAC or passkey.
            string key = name.ToLowerInvariant();
            if (!Sensors.Accepts(key))
            {
                continue;
            }

            if (double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out double number)
                && double.IsFinite(number))
            {
                metrics[key] = number;
            }
        }

        if (metrics.Count == 0)
        {
            logger.LogWarning("Rejected station upload without recognized measurements");
            return Results.BadRequest("No recognized weather measurements.");
        }

        if (observed is null)
        {
            logger.LogWarning("Station upload has no valid observation time; using receipt time {Received}", received);
        }
        store.Save(observed, received, metrics);
        return Results.Text("success");
    }
}