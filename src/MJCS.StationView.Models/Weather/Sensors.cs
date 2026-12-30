using System.Text.RegularExpressions;

namespace MJCS.StationView.Models.Weather;

/// <summary>Defines the supported weather fields and the sensor identifiers that can be named.</summary>
public static partial class Sensors
{
    private static readonly HashSet<string> Standard =
    [
        "tempf", "tempinf", "humidity", "humidityin", "dewptf", "windchillf", "feelslike", "dewptinf", "feelslikein", "dewpt1f", "heatindex1f",
        "winddir", "windspeedmph", "windgustmph", "maxdailygust", "baromrelin", "baromabsin",
        "rainin", "rainratein", "hourlyrainin", "dailyrainin", "weeklyrainin", "monthlyrainin",
        "lightning_time", "lightning_day", "lightning_distance",
        "yearlyrainin", "eventrainin", "totalrainin", "solarradiation", "uv", "battout", "battin"
    ];

    /// <summary>Matches numbered channel temperature, humidity, and battery measurements.</summary>
    [GeneratedRegex(@"^(temp[0-9]+f|humidity[0-9]+|batt[0-9]+)$")]
    private static partial Regex ExtraSensor();

    /// <summary>Matches the identifiers used to name numbered channels.</summary>
    [GeneratedRegex(@"^channel-[0-9]{1,10}$")]
    private static partial Regex SensorChannel();

    /// <summary>Checks whether the dashboard supports a custom name for the given sensor identifier.</summary>
    public static bool IsNameable(string sensor) => sensor is "outdoor" or "indoor" || SensorChannel().IsMatch(sensor);

    /// <summary>Checks whether a normalized upload field is a supported numeric measurement.</summary>
    public static bool Accepts(string key) => Standard.Contains(key) || ExtraSensor().IsMatch(key);
}