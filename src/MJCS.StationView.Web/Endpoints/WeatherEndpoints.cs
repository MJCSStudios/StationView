using MJCS.StationView.Models.Station;
using MJCS.StationView.Models.Summaries;
using MJCS.StationView.Models.Weather;
using MJCS.StationView.Persistence;

namespace MJCS.StationView.Web.Endpoints;

/// <summary>Serves current readings, historical chart data, and calendar summaries.</summary>
public static class WeatherEndpoints
{
    /// <summary>Registers the dashboard API and the original combined weather route.</summary>
    /// <param name="endpoints">The application's route builder.</param>
    public static void MapWeatherEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet("/api/weather", GetWeather);
        endpoints.MapGet("/api/weather/current", GetCurrent);
        endpoints.MapGet("/api/weather/history", GetHistory);
        endpoints.MapGet("/api/weather/summary", GetSummary);
    }

    /// <summary>Returns the latest sample, sensor labels, and upload timing for lightweight polling.</summary>
    private static IResult GetCurrent(WeatherStore store, WeatherSettings settings)
    {
        DateTimeOffset now = DateTimeOffset.UtcNow;
        StationLocation? location = store.Location();
        return Results.Ok(new
        {
            latest = store.Latest(),
            sensorNames = store.SensorNames(),
            stationModel = store.StationModel(),
            location,
            isDaytime = location is null ? (bool?)null : SolarPosition.IsDaylight(now, location),
            until = now.ToUnixTimeSeconds(),
            staleAfterSeconds = Math.Max(settings.UploadIntervalSeconds, 1) * 3L,
            uploadIntervalSeconds = Math.Max(settings.UploadIntervalSeconds, 1)
        });
    }

    /// <summary>Returns only the measurements requested for a chart.</summary>
    private static IResult GetHistory(string? metrics, int? hours, int? minutes, WeatherStore store, WeatherSettings settings)
    {
        // Validate the complete selection before building JSON projections in the persistence layer.
        string[] requested = (metrics ?? "")
	        .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .Distinct(StringComparer.Ordinal).ToArray();
        if (requested.Length is 0 or > 64 || requested.Any(key => !Sensors.Accepts(key)))
        {
            return Results.BadRequest("Choose between 1 and 64 supported measurements.");
        }

        DateTimeOffset now = DateTimeOffset.UtcNow;
        HistoryWindow window = HistoryRange(now, hours, minutes);
        return Results.Ok(new
        {
            history = store.ChartHistory(window.Start, now.AddMinutes(5).ToUnixTimeSeconds(), window.BucketSeconds, requested),
            until = now.ToUnixTimeSeconds(),
            bucketSeconds = window.BucketSeconds,
            staleAfterSeconds = Math.Max(settings.UploadIntervalSeconds, 1) * 3L
        });
    }

    /// <summary>Returns full-resolution calendar summaries and available measurement keys.</summary>
    private static IResult GetSummary(WeatherStore store, WeatherSettings settings)
    {
        WeatherOverview overview = store.Overview(DateTimeOffset.UtcNow, settings.TimeZone);
        return Results.Ok(new
        {
            rainfallTotals = overview.Rainfall,
            temperatureRanges = overview.Temperatures,
            metricKeys = overview.MetricKeys,
            archiveStatistics = store.ArchiveStatistics(settings.TimeZone)
        });
    }

    /// <summary>Builds the original dashboard snapshot for callers that need all measurements.</summary>
    /// <param name="hours">The lookback in hours, defaulting to 24 and capped at one year.</param>
    /// <param name="minutes">An optional short lookback in minutes, clamped to 1–60. Takes precedence over hours.</param>
    /// <param name="store">The store for readings and sensor names.</param>
    /// <param name="settings">The reporting time zone and expected upload interval.</param>
    private static IResult GetWeather(int? hours, int? minutes, WeatherStore store, WeatherSettings settings)
    {
        DateTimeOffset now = DateTimeOffset.UtcNow;
        HistoryWindow window = HistoryRange(now, hours, minutes);
        WeatherOverview overview = store.Overview(now, settings.TimeZone);
        return Results.Ok(new
        {
            latest = store.Latest(),
            rainfallTotals = overview.Rainfall,
            temperatureRanges = overview.Temperatures,
            sensorNames = store.SensorNames(),
            stationModel = store.StationModel(),
            history = store.History(window.Start, window.BucketSeconds),
            bucketSeconds = window.BucketSeconds,
            staleAfterSeconds = Math.Max(settings.UploadIntervalSeconds, 1) * 3L,
            uploadIntervalSeconds = Math.Max(settings.UploadIntervalSeconds, 1)
        });
    }

    /// <summary>Chooses a UTC cutoff and limits the sample density of longer chart windows.</summary>
    private static HistoryWindow HistoryRange(DateTimeOffset now, int? hours, int? minutes)
    {
        // Minute ranges retain full detail, while long chart windows use progressively wider sample buckets.
        int range = Math.Clamp(hours ?? 24, 1, 365 * 24);
        DateTimeOffset start = minutes.HasValue
            ? now.AddMinutes(-Math.Clamp(minutes.Value, 1, 60))
            : now.AddHours(-range);
        int bucketSeconds = minutes.HasValue || range <= 168 ? 0 : range <= 30 * 24 ? 1800 : range <= 90 * 24 ? 3600 : 7200;
        return new HistoryWindow(start.ToUnixTimeSeconds(), bucketSeconds);
    }
}