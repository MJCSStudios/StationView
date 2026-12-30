namespace MJCS.StationView.Models.History;

/// <summary>Counts the stored archive without loading measurement payloads.</summary>
/// <param name="days">Station-local calendar dates containing at least one reading.</param>
/// <param name="entries">Total saved reading rows, including receipt-only samples.</param>
public sealed class ArchiveStatistics(int days, long entries)
{
    /// <summary>Station-local calendar dates containing at least one reading.</summary>
    public int Days { get; init; } = days;

    /// <summary>Total saved reading rows, including receipt-only samples.</summary>
    public long Entries { get; init; } = entries;
}