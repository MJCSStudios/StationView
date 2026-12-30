using MJCS.StationView.Models.Station;
using MJCS.StationView.Persistence;

namespace MJCS.StationView.Web.Endpoints;

/// <summary>Manages shared dashboard configuration persisted in SQLite.</summary>
public static class SettingsEndpoints
{
    /// <summary>Registers retrieval and updates of the station model.</summary>
    /// <param name="endpoints">The application's route builder.</param>
    public static void MapSettingsEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet("/api/settings", (WeatherStore store) => Results.Ok(new { model = store.StationModel(), location = store.Location() }));
        endpoints.MapPut("/api/settings", SetStationModel);
        endpoints.MapPut("/api/settings/location", SetLocation);
    }

    /// <summary>Validates paired coordinates before persisting or clearing the shared location.</summary>
    /// <param name="update">The requested coordinates.</param>
    /// <param name="store">The shared configuration store.</param>
    private static IResult SetLocation(StationLocationUpdate update, WeatherStore store)
    {
        if (update.Latitude.HasValue != update.Longitude.HasValue)
        {
            return Results.BadRequest("Enter both latitude and longitude, or leave both blank.");
        }
        if (update.Latitude.HasValue && (!double.IsFinite(update.Latitude.Value)
            || Math.Abs(update.Latitude.Value) > 90 || !double.IsFinite(update.Longitude!.Value)
            || Math.Abs(update.Longitude.Value) > 180))
        {
            return Results.BadRequest("Latitude must be -90 to 90 and longitude -180 to 180.");
        }
        store.SetLocation(update.Latitude.HasValue
            ? new StationLocation(update.Latitude.Value, update.Longitude!.Value) : null);
        return Results.NoContent();
    }

    /// <summary>Validates and persists the station model shown in the header.</summary>
    /// <param name="update">The requested station model.</param>
    /// <param name="store">The shared configuration and measurement store.</param>
    /// <param name="loggerFactory">The logger factory for creating loggers.</param>
    private static IResult SetStationModel(StationModelUpdate update, WeatherStore store, ILoggerFactory loggerFactory)
    {
        string model = update.Model?.Trim() ?? "";
        if (model.Length > 40 || model.Any(char.IsControl))
        {
            return Results.BadRequest("Enter a model number of up to 40 characters.");
        }

        // Clearing the display model restores the original default shared by all browser sessions.
        store.SetStationModel(model.Length == 0 ? "WS-2902" : model);
        loggerFactory.CreateLogger("StationSettings").LogInformation("Updated station model {Model}", model);
        return Results.NoContent();
    }
}