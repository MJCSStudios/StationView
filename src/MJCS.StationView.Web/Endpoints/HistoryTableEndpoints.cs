using MJCS.StationView.Persistence;
using System.Globalization;

namespace MJCS.StationView.Web.Endpoints;

/// <summary>Serves database-backed date choices and full-resolution history tables.</summary>
public static class HistoryTableEndpoints
{
    /// <summary>Registers the history table's available dates, summaries, and daily readings.</summary>
    /// <param name="endpoints">The application route builder.</param>
    public static void MapHistoryTableEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet("/api/weather/dates", (WeatherStore store, WeatherSettings settings) =>
            Results.Ok(new { dates = store.AvailableDates(settings.TimeZone), timeZone = settings.TimeZone.Id }));
        endpoints.MapGet("/api/weather/table", GetReport);
        endpoints.MapGet("/api/weather/table/day", GetDay);
    }

    /// <summary>Returns overall and daily statistics for an inclusive local-date interval.</summary>
    /// <param name="start">The first ISO calendar date.</param>
    /// <param name="end">The last ISO calendar date.</param>
    /// <param name="store">The full-resolution measurement store.</param>
    /// <param name="settings">The station calendar configuration.</param>
    private static IResult GetReport(string start, string end, WeatherStore store, WeatherSettings settings)
    {
        // Validate both boundaries against actual stored dates, including gaps inside the overall date range.
        List<DateOnly> available = store.AvailableDates(settings.TimeZone);
        if (!TryDate(start, available, out DateOnly first) || !TryDate(end, available, out DateOnly last) || first > last)
        {
            return Results.BadRequest("Choose available start and end dates in chronological order.");
        }
        return Results.Ok(store.GridReport(first, last, settings.TimeZone));
    }

    /// <summary>Returns every stored sample for an available station-local date.</summary>
    /// <param name="date">The selected ISO calendar date.</param>
    /// <param name="store">The full-resolution measurement store.</param>
    /// <param name="settings">The station calendar configuration.</param>
    private static IResult GetDay(string date, WeatherStore store, WeatherSettings settings)
    {
        if (!TryDate(date, store.AvailableDates(settings.TimeZone), out DateOnly selected))
        {
            return Results.BadRequest("Choose a date that contains stored readings.");
        }
        return Results.Ok(store.GridDayReadings(selected, settings.TimeZone));
    }

    /// <summary>Accepts only ISO dates included in the database's available-date catalog.</summary>
    /// <param name="value">The ISO calendar date.</param>
    /// <param name="available">Dates that contain station samples.</param>
    /// <param name="date">The parsed date when valid.</param>
    /// <returns>Whether the date is available.</returns>
    private static bool TryDate(string value, List<DateOnly> available, out DateOnly date) =>
        DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date)
        && available.Contains(date);
}