namespace MJCS.StationView.Models.Forecast;

/// <summary>A persisted successful provider response and its retrieval time.</summary>
/// <param name="fetchedAt">The UTC time when the provider response was retrieved.</param>
/// <param name="updatedAt">The time when the provider last updated the forecast.</param>
/// <param name="periods">The forecast periods saved in the cache.</param>
public sealed class ForecastCache(DateTimeOffset fetchedAt, DateTimeOffset updatedAt, ForecastPeriod[] periods)
{
    /// <summary>The UTC time when the provider response was retrieved.</summary>
    public DateTimeOffset FetchedAt { get; init; } = fetchedAt;

    /// <summary>The time when the provider last updated the forecast.</summary>
    public DateTimeOffset UpdatedAt { get; init; } = updatedAt;

    /// <summary>The forecast periods saved in the cache.</summary>
    public ForecastPeriod[] Periods { get; init; } = periods;
}