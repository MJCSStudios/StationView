namespace MJCS.StationView.Models.Station;

/// <summary>Carries a request to set or clear a custom sensor name.</summary>
/// <param name="name">The new display name. A blank or null value clears the saved name.</param>
public sealed class SensorNameUpdate(string? name)
{
    /// <summary>The new display name. A blank or null value clears the saved name.</summary>
    public string? Name { get; init; } = name;
}