namespace MJCS.StationView.Models.History;

/// <summary>Aggregated measurements and the number of station samples in an interval.</summary>
/// <param name="count">The number of samples in the interval.</param>
/// <param name="metrics">Statistics keyed by measurement name.</param>
public sealed class GridStatisticsSet(long count, Dictionary<string, GridStatistics> metrics)
{
    /// <summary>The number of samples in the interval.</summary>
    public long Count { get; init; } = count;

    /// <summary>Statistics keyed by measurement name.</summary>
    public Dictionary<string, GridStatistics> Metrics { get; init; } = metrics;
}