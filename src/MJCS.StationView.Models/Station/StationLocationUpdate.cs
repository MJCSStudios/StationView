namespace MJCS.StationView.Models.Station;

/// <summary>Carries optional station coordinates. Both null clears the location.</summary>
/// <param name="latitude">Latitude in degrees, north positive.</param>
/// <param name="longitude">Longitude in degrees, east positive.</param>
public sealed class StationLocationUpdate(double? latitude, double? longitude)
{
    /// <summary>Latitude in degrees, north positive.</summary>
    public double? Latitude { get; init; } = latitude;

    /// <summary>Longitude in degrees, east positive.</summary>
    public double? Longitude { get; init; } = longitude;
}