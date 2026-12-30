namespace MJCS.StationView.Models.History;

/// <summary>Full-resolution measurement statistics for a station-local date.</summary>
/// <param name="date">The local calendar date.</param>
/// <param name="statistics">The day's aggregates.</param>
public sealed class GridDay(DateOnly date, GridStatisticsSet statistics)
{
    /// <summary>The local calendar date.</summary>
    public DateOnly Date { get; init; } = date;

    /// <summary>The day's aggregates.</summary>
    public GridStatisticsSet Statistics { get; init; } = statistics;
}