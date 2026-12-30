namespace MJCS.StationView.Web.Forecast;

/// <summary>Tracks the next permitted forecast refresh and consecutive failure count.</summary>
/// <param name="at">The earliest time at which another refresh is permitted.</param>
/// <param name="failures">The consecutive failures used to calculate retry backoff.</param>
internal sealed class ForecastRetryState(DateTimeOffset at, int failures)
{
    /// <summary>The earliest time at which another refresh is permitted.</summary>
    public DateTimeOffset At { get; init; } = at;

    /// <summary>The consecutive failures used to calculate retry backoff.</summary>
    public int Failures { get; init; } = failures;
}