namespace MJCS.StationView.Models.Summaries;

/// <summary>Combines database-derived rainfall totals and temperature extremes for Quick View.</summary>
/// <param name="rainfall">The current calendar rainfall totals.</param>
/// <param name="temperatures">Temperature ranges keyed first by measurement and then by calendar period.</param>
/// <param name="metricKeys">Measurement keys available in the dashboard's historical lookback.</param>
public sealed class WeatherOverview(RainfallTotals rainfall, Dictionary<string, Dictionary<string, TemperatureRange>> temperatures, IReadOnlySet<string> metricKeys)
{
	/// <summary>The current calendar rainfall totals.</summary>
	public RainfallTotals Rainfall { get; init; } = rainfall;

	/// <summary>Temperature ranges keyed first by measurement and then by calendar period.</summary>
	public Dictionary<string, Dictionary<string, TemperatureRange>> Temperatures { get; init; } = temperatures;

	/// <summary>Measurement keys available in the dashboard's historical lookback.</summary>
	public IReadOnlySet<string> MetricKeys { get; init; } = metricKeys;
}