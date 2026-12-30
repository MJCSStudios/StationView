namespace MJCS.StationView.Models.Summaries;

/// <summary>The observed temperature extremes for a sensor and time period.</summary>
/// <param name="low">The lowest reading in degrees Fahrenheit.</param>
/// <param name="high">The highest reading in degrees Fahrenheit.</param>
/// <param name="lowDate">The local calendar date of the lowest reading.</param>
/// <param name="highDate">The local calendar date of the highest reading.</param>
public sealed class TemperatureRange(double low, double high, DateOnly? lowDate = null, DateOnly? highDate = null)
{
    /// <summary>The lowest reading in degrees Fahrenheit.</summary>
    public double Low { get; init; } = low;

    /// <summary>The highest reading in degrees Fahrenheit.</summary>
    public double High { get; init; } = high;

    /// <summary>The local calendar date of the lowest reading.</summary>
    public DateOnly? LowDate { get; init; } = lowDate;

    /// <summary>The local calendar date of the highest reading.</summary>
    public DateOnly? HighDate { get; init; } = highDate;
}