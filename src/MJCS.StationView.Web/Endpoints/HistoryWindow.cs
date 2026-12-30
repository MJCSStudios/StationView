namespace MJCS.StationView.Web.Endpoints;

/// <summary>Defines the UTC cutoff and sample density for a weather history query.</summary>
/// <param name="start">The inclusive cutoff in Unix seconds.</param>
/// <param name="bucketSeconds">The sample bucket width in seconds, or zero for full resolution.</param>
internal sealed class HistoryWindow(long start, int bucketSeconds)
{
    /// <summary>The inclusive cutoff in Unix seconds.</summary>
    public long Start { get; init; } = start;

    /// <summary>The sample bucket width in seconds, or zero for full resolution.</summary>
    public int BucketSeconds { get; init; } = bucketSeconds;
}