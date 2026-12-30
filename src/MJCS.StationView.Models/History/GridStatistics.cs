namespace MJCS.StationView.Models.History;

/// <summary>Describes a measurement's mean and observed extremes over a selected interval.</summary>
/// <param name="average">The per-reading mean, using circular averaging for wind direction.</param>
/// <param name="high">The largest measurement.</param>
/// <param name="highTime">The earliest timestamp of the largest measurement.</param>
/// <param name="low">The smallest measurement.</param>
/// <param name="lowTime">The earliest timestamp of the smallest measurement.</param>
public sealed class GridStatistics(double average, double high, long highTime, double low, long lowTime)
{
    /// <summary>The per-reading mean, using circular averaging for wind direction.</summary>
    public double Average { get; init; } = average;

    /// <summary>The largest measurement.</summary>
    public double High { get; init; } = high;

    /// <summary>The earliest timestamp of the largest measurement.</summary>
    public long HighTime { get; init; } = highTime;

    /// <summary>The smallest measurement.</summary>
    public double Low { get; init; } = low;

    /// <summary>The earliest timestamp of the smallest measurement.</summary>
    public long LowTime { get; init; } = lowTime;
}