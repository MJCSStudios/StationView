namespace MJCS.StationView.Models.Summaries;

/// <summary>Rainfall in inches for the current local calendar periods. A null total indicates no readings.</summary>
/// <param name="week">The total since the most recent Sunday.</param>
/// <param name="month">The total since the first day of the month.</param>
/// <param name="year">The total since January 1.</param>
public sealed class RainfallTotals(double? week, double? month, double? year)
{
    /// <summary>The total since the most recent Sunday.</summary>
    public double? Week { get; init; } = week;

    /// <summary>The total since the first day of the month.</summary>
    public double? Month { get; init; } = month;

    /// <summary>The total since January 1.</summary>
    public double? Year { get; init; } = year;
}