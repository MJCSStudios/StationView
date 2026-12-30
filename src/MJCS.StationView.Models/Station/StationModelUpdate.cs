namespace MJCS.StationView.Models.Station;

/// <summary>Carries an update to the station model displayed by the dashboard.</summary>
/// <param name="model">The model number. Blank or null resets to WS-2902.</param>
public sealed class StationModelUpdate(string? model)
{
    /// <summary>The model number. Blank or null resets to WS-2902.</summary>
    public string? Model { get; init; } = model;
}