using MJCS.StationView.Models.History;

namespace MJCS.StationView.Persistence;

/// <summary>Accumulates full-resolution readings without retaining their individual samples.</summary>
internal sealed class GridStatisticsBuilder
{
    private readonly Dictionary<string, GridStatistics> values = [];
    private readonly Dictionary<string, long> counts = [];
    private readonly Dictionary<string, double> sums = [];
    private double windSine;
    private double windCosine;
    private long count;

    /// <summary>Adds the measurements in a single station sample.</summary>
    /// <param name="time">The sample timestamp in Unix seconds.</param>
    /// <param name="metrics">The sample's reported and derived measurements.</param>
    public void Add(long time, Dictionary<string, double> metrics)
    {
        // Count samples separately from individual measurements because optional fields can be absent.
        count++;
        foreach (KeyValuePair<string, double> metric in metrics)
        {
            string key = metric.Key;
            double value = metric.Value;
            if (values.TryGetValue(key, out GridStatistics? current))
            {
                values[key] = new GridStatistics(
                    current.Average,
                    Math.Max(current.High, value),
                    value > current.High ? time : current.HighTime,
                    Math.Min(current.Low, value),
                    value < current.Low ? time : current.LowTime);
                // Each mean uses the number of samples that actually report this measurement.
                counts[key]++;
                sums[key] += value;
            }
            else
            {
                values.Add(key, new GridStatistics(value, value, time, value, time));
                counts.Add(key, 1);
                sums.Add(key, value);
            }

            // Averages near north must not turn 350 and 10 degrees into 180 degrees.
            if (key == "winddir")
            {
                double radians = value * Math.PI / 180;
                windSine += Math.Sin(radians);
                windCosine += Math.Cos(radians);
            }
        }
    }

    /// <summary>Materializes the aggregates after all samples have been processed.</summary>
    /// <returns>The sample count and statistics for each available measurement.</returns>
    public GridStatisticsSet Build() =>
	    new GridStatisticsSet(count,
		    values.ToDictionary(pair => pair.Key,
			    pair => new GridStatistics(
				    pair.Key == "winddir"
					    ? (Math.Atan2(windSine, windCosine) * 180 / Math.PI + 360) % 360
					    : sums[pair.Key] / counts[pair.Key], pair.Value.High, pair.Value.HighTime, pair.Value.Low,
				    pair.Value.LowTime)));
}