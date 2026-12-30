namespace MJCS.StationView.Models.Forecast;

/// <summary>A cache-only dashboard response with freshness information.</summary>
/// <param name="status">The forecast availability state: location-required, unavailable, ready, or stale.</param>
/// <param name="fetchedAt">The last successful retrieval time, or null when no forecast is cached.</param>
/// <param name="updatedAt">The provider update time, or null when no forecast is cached.</param>
/// <param name="periods">The cached forecast periods available to the dashboard.</param>
public sealed class ForecastSnapshot(string status, DateTimeOffset? fetchedAt, DateTimeOffset? updatedAt, ForecastPeriod[] periods)
{
    /// <summary>The forecast availability state: location-required, unavailable, ready, or stale.</summary>
    public string Status { get; init; } = status;

    /// <summary>The last successful retrieval time, or null when no forecast is cached.</summary>
    public DateTimeOffset? FetchedAt { get; init; } = fetchedAt;

    /// <summary>The provider update time, or null when no forecast is cached.</summary>
    public DateTimeOffset? UpdatedAt { get; init; } = updatedAt;

    /// <summary>The cached forecast periods available to the dashboard.</summary>
    public ForecastPeriod[] Periods { get; init; } = periods;
}