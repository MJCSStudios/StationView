namespace MJCS.StationView.Models.Readings;

/// <summary>Represents a weather sample returned by the dashboard API.</summary>
/// <param name="time">The observation time, or receipt time if unavailable, in Unix seconds.</param>
/// <param name="received">The upload receipt time in Unix seconds.</param>
/// <param name="metrics">Reported measurements with missing values derived where possible.</param>
/// <param name="rainRateEstimated">Whether the rain rate represents a one-hour average.</param>
public sealed class Reading(long time, long received, Dictionary<string, double> metrics, bool rainRateEstimated)
{
    /// <summary>The observation time, or receipt time if unavailable, in Unix seconds.</summary>
    public long Time { get; init; } = time;

    /// <summary>The upload receipt time in Unix seconds.</summary>
    public long Received { get; init; } = received;

    /// <summary>Reported measurements with missing values derived where possible.</summary>
    public Dictionary<string, double> Metrics { get; init; } = metrics;

    /// <summary>Whether the rain rate represents a one-hour average.</summary>
    public bool RainRateEstimated { get; init; } = rainRateEstimated;
}