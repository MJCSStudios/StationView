namespace MJCS.StationView.Models.History;

/// <summary>Combines overall and per-day statistics for the selected dates.</summary>
/// <param name="summary">The statistics over the entire requested interval.</param>
/// <param name="days">The daily statistics in chronological order.</param>
public sealed class GridReport(GridStatisticsSet summary, List<GridDay> days)
{
    /// <summary>The statistics over the entire requested interval.</summary>
    public GridStatisticsSet Summary { get; init; } = summary;

    /// <summary>The daily statistics in chronological order.</summary>
    public List<GridDay> Days { get; init; } = days;
}