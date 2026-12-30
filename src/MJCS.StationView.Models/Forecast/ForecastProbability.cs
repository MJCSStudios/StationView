namespace MJCS.StationView.Models.Forecast;

/// <summary>The provider's nullable precipitation percentage.</summary>
/// <param name="value">The precipitation probability as a percentage, or null when unavailable.</param>
public sealed class ForecastProbability(double? value)
{
    /// <summary>The precipitation probability as a percentage, or null when unavailable.</summary>
    public double? Value { get; init; } = value;
}