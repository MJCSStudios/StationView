using MJCS.StationView.Models.Station;
using MJCS.StationView.Persistence;
using System.Globalization;
using System.Text.Json;
using MJCS.StationView.Models.Forecast;

namespace MJCS.StationView.Web.Forecast;

/// <summary>Refreshes the NWS forecast independently of dashboard requests and retains the last good response.</summary>
public sealed class ForecastService(WeatherStore store, HttpClient client, TimeProvider time,
    ILogger<ForecastService> logger) : BackgroundService
{
    private readonly SemaphoreSlim refreshLock = new(1);
    private readonly Dictionary<string, ForecastRetryState> retries = new();

    /// <summary>Checks once per minute; successful forecasts are downloaded no more than hourly.</summary>
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using PeriodicTimer timer = new(TimeSpan.FromMinutes(1), time);
        while (true)
        {
            await RefreshAsync(stoppingToken);
            await timer.WaitForNextTickAsync(stoppingToken);
        }
    }

    /// <summary>Returns only unexpired periods for the currently configured location, without network I/O.</summary>
    public ForecastSnapshot Snapshot(bool hourly = false)
    {
        StationLocation? location = store.Location();
        if (location is null)
        {
            return new ForecastSnapshot("location-required", null, null, []);
        }

        ForecastCache? cache = Load(CacheKey(location, hourly));
        if (cache is null)
        {
            return new ForecastSnapshot("unavailable", null, null, []);
        }

        DateTimeOffset now = time.GetUtcNow();
        ForecastPeriod[] periods = cache.Periods.Where(period => period.EndTime > now).ToArray();
        string status = periods.Length == 0 ? "unavailable"
            : now - cache.FetchedAt >= TimeSpan.FromHours(1) ? "stale" : "ready";
        return new ForecastSnapshot(status, cache.FetchedAt, cache.UpdatedAt, periods);
    }

    /// <summary>Serializes location-specific refreshes and backs off failures without replacing cached data.</summary>
    public async Task RefreshAsync(CancellationToken cancellationToken)
    {
        await refreshLock.WaitAsync(cancellationToken);
        try
        {
            StationLocation? location = store.Location();
            if (location is null)
            {
                return;
            }
            // Independent cache/retry state lets either feed remain available when the other fails.
            await RefreshFeedAsync(location, false, cancellationToken);
            await RefreshFeedAsync(location, true, cancellationToken);
        }
        finally
        {
            refreshLock.Release();
        }
    }

    /// <summary>Refreshes one feed only when its cache and failure backoff permit another provider request.</summary>
    private async Task RefreshFeedAsync(StationLocation location, bool hourly, CancellationToken cancellationToken)
    {
        string key = CacheKey(location, hourly);
        DateTimeOffset now = time.GetUtcNow();
        ForecastCache? cache = Load(key);
        if (cache is not null && now - cache.FetchedAt < TimeSpan.FromHours(1))
        {
            return;
        }
        // Missing class instances retain the former struct's immediate first-attempt defaults.
        ForecastRetryState retry = retries.GetValueOrDefault(key) ?? new ForecastRetryState(DateTimeOffset.MinValue, 0);
        if (now < retry.At)
        {
            return;
        }
        try
        {
            // Resolve the grid each refresh so moved/reassigned NWS grids cannot leave a stale endpoint.
            using JsonDocument point = JsonDocument.Parse(await client.GetStringAsync(
                "https://api.weather.gov/points/" + LocationKey(location), cancellationToken));
            Uri forecast = new(point.RootElement.GetProperty("properties").GetProperty(hourly ? "forecastHourly" : "forecast").GetString()!);
            if (forecast.Scheme != "https" || forecast.Host != "api.weather.gov")
            {
                throw new InvalidOperationException("Unexpected NWS forecast destination.");
            }
            using JsonDocument response = JsonDocument.Parse(await client.GetStringAsync(forecast, cancellationToken));
            JsonElement properties = response.RootElement.GetProperty("properties");
            ForecastPeriod[] periods = properties.GetProperty("periods").Deserialize<ForecastPeriod[]>(JsonOptions)!;
            if (periods.Length == 0 || periods.Any(period => period.EndTime <= period.StartTime))
            {
                throw new InvalidOperationException("Empty or invalid NWS forecast periods.");
            }
            ForecastCache replacement = new(now, properties.GetProperty("updateTime").GetDateTimeOffset(), periods);
            store.SaveForecastCache(key, JsonSerializer.Serialize(replacement));
            retries[key] = new ForecastRetryState(now.AddHours(1), 0);
            logger.LogInformation("Updated NWS forecast; hourly {Hourly}, {PeriodCount} periods", hourly, periods.Length);
        }
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            int failures = Math.Min(retry.Failures + 1, 5);
            DateTimeOffset retryAt = now.AddMinutes(Math.Min(60, 5 * Math.Pow(2, failures - 1)));
            retries[key] = new ForecastRetryState(retryAt, failures);
            // Do not log provider payloads or coordinates. A failed refresh never deletes the last good cache.
            logger.LogWarning("NWS forecast refresh failed ({ErrorType}); retry after {RetryAt}",
                exception.GetType().Name, retryAt);
        }
    }

    /// <summary>Reads a validated cache written by this service.</summary>
    private ForecastCache? Load(string key)
    {
        string? json = store.ReadForecastCache(key);
        return json is null ? null : JsonSerializer.Deserialize<ForecastCache>(json);
    }

    /// <summary>Formats paired coordinates with a culture-independent key.</summary>
    private static string LocationKey(StationLocation location) =>
        location.Latitude.ToString("F4", CultureInfo.InvariantCulture) + "," + location.Longitude.ToString("F4", CultureInfo.InvariantCulture);

    /// <summary>Keeps the original daily cache compatible while isolating hourly forecasts by location.</summary>
    private static string CacheKey(StationLocation location, bool hourly) => (hourly ? "hourly:" : "") + LocationKey(location);

    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };
}