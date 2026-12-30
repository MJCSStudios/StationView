using MJCS.StationView.Models.Station;
using MJCS.StationView.Models.Weather;
using MJCS.StationView.Persistence;

namespace MJCS.StationView.Web.Endpoints;

/// <summary>Accepts updates to the dashboard's custom sensor names.</summary>
public static class SensorEndpoints
{
    /// <summary>Registers the sensor name update route.</summary>
    /// <param name="endpoints">The application's route builder.</param>
    public static void MapSensorEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapPut("/api/sensor-names/{sensor}", SetSensorName);
    }

    /// <summary>Validates the sensor and display name before saving or clearing it.</summary>
    /// <param name="sensor">The station sensor identifier from the route.</param>
    /// <param name="update">The requested display name.</param>
    /// <param name="store">The store for sensor name overrides.</param>
    /// <param name="loggerFactory">The logger factory for creating loggers.</param>
    private static IResult SetSensorName(string sensor, SensorNameUpdate update, WeatherStore store, ILoggerFactory loggerFactory)
    {
        if (!Sensors.IsNameable(sensor))
        {
            return Results.BadRequest("Unknown sensor.");
        }

        string name = update.Name?.Trim() ?? "";
        if (name.Length > 40 || name.Any(char.IsControl))
        {
            return Results.BadRequest("Enter a sensor name of up to 40 characters.");
        }

        // An empty name clears the override so clients can fall back to the sensor label.
        store.SetSensorName(sensor, name);
        loggerFactory.CreateLogger("StationSettings").LogInformation("Updated sensor name for {Sensor}; cleared {Cleared}", sensor, name.Length == 0);
        return Results.NoContent();
    }
}