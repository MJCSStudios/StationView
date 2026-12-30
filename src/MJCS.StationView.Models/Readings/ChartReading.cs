using System.Text.Json.Serialization;

namespace MJCS.StationView.Models.Readings;

/// <summary>A timestamp and the selected measurements returned for a chart.</summary>
/// <param name="time">The sample time in Unix seconds.</param>
/// <param name="metrics">The requested chart values available for the sample.</param>
/// <param name="rainRateEstimated">Whether the selected rain rate is a one-hour estimate.</param>
public sealed class ChartReading(long time, Dictionary<string, double> metrics, bool rainRateEstimated)
{
    /// <summary>The sample time in Unix seconds.</summary>
    public long Time { get; init; } = time;

    /// <summary>The requested chart values available for the sample.</summary>
    public Dictionary<string, double> Metrics { get; init; } = metrics;

    /// <summary>Whether the selected rain rate is a one-hour estimate.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool RainRateEstimated { get; init; } = rainRateEstimated;
}