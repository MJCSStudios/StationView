namespace MJCS.StationView.Models.Station;

/// <summary>The optional station coordinates used for local solar calculations.</summary>
/// <param name="latitude">Latitude in degrees, north positive.</param>
/// <param name="longitude">Longitude in degrees, east positive.</param>
public sealed class StationLocation(double latitude, double longitude)
{
    /// <summary>Latitude in degrees, north positive.</summary>
    public double Latitude { get; init; } = latitude;

    /// <summary>Longitude in degrees, east positive.</summary>
    public double Longitude { get; init; } = longitude;
}