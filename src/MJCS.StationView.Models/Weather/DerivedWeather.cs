namespace MJCS.StationView.Models.Weather;

/// <summary>Estimates missing dashboard measurements from the values reported in the same sample.</summary>
public static class DerivedWeather
{
    /// <summary>Fills missing dew points, apparent temperatures, and rain rate while preserving supplied values.</summary>
    /// <param name="metrics">The reading's measurements to enrich in place.</param>
    /// <returns>Whether the rain rate was estimated from the preceding hour's rainfall.</returns>
    public static bool AddMissingValues(Dictionary<string, double> metrics)
    {
        AddOutdoorConditions(metrics);
        AddShelteredConditions(metrics, "tempinf", "humidityin", "dewptinf", "feelslikein");
        AddShelteredConditions(metrics, "temp1f", "humidity1", "dewpt1f", "heatindex1f");

        // Inches accumulated over the last hour gives the mean rate for that hour.
        return metrics.TryGetValue("hourlyrainin", out double hourlyRain) && hourlyRain >= 0
            && metrics.TryAdd("rainratein", hourlyRain);
    }

    /// <summary>Lists reported values needed to derive a measurement when it is absent.</summary>
    /// <param name="key">The requested chart measurement.</param>
    public static IReadOnlyList<string> Dependencies(string key) => key switch
    {
        "dewptf" => ["tempf", "humidity"],
        "feelslike" => ["tempf", "humidity", "windspeedmph"],
        "dewptinf" or "feelslikein" => ["tempinf", "humidityin"],
        "dewpt1f" or "heatindex1f" => ["temp1f", "humidity1"],
        "rainratein" => ["hourlyrainin"],
        _ => []
    };

    /// <summary>Derives dew point and apparent temperature from a sheltered sensor's temperature and humidity.</summary>
    private static void AddShelteredConditions(Dictionary<string, double> metrics, string temperatureKey,
        string humidityKey, string dewPointKey, string apparentTemperatureKey)
    {
        if (!TryGetTemperature(metrics, temperatureKey, out double temperature)
            || !TryGetHumidity(metrics, humidityKey, out double humidity))
        {
            return;
        }

        AddDewPoint(metrics, dewPointKey, temperature, humidity);
        if (!metrics.ContainsKey(apparentTemperatureKey))
        {
            metrics.Add(apparentTemperatureKey, HeatIndex(temperature, humidity));
        }
    }

    /// <summary>Reads a Fahrenheit temperature within the supported calculation range.</summary>
    private static bool TryGetTemperature(Dictionary<string, double> metrics, string key, out double value) =>
        metrics.TryGetValue(key, out value) && value is >= -100 and <= 160;

    /// <summary>Reads a positive relative humidity percentage suitable for weather calculations.</summary>
    private static bool TryGetHumidity(Dictionary<string, double> metrics, string key, out double value) =>
        metrics.TryGetValue(key, out value) && value is > 0 and <= 100;

    /// <summary>Estimates dew point in degrees Fahrenheit using the Magnus approximation.</summary>
    private static void AddDewPoint(Dictionary<string, double> metrics, string key,
        double temperature, double humidity)
    {
        // A console-supplied dew point takes precedence over the estimate from temperature and humidity.
        if (metrics.ContainsKey(key))
        {
            return;
        }

        // Magnus approximation in Celsius, converted back to Fahrenheit.
        double celsius = (temperature - 32) * 5 / 9;
        double saturation = Math.Log(humidity / 100) + 17.625 * celsius / (243.04 + celsius);
        double dewPoint = 243.04 * saturation / (17.625 - saturation);
        metrics.Add(key, dewPoint * 9 / 5 + 32);
    }

    /// <summary>Uses outdoor conditions to select the appropriate feels-like estimate and calculate dew point.</summary>
    private static void AddOutdoorConditions(Dictionary<string, double> metrics)
    {
        if (!TryGetTemperature(metrics, "tempf", out double temperature))
        {
            return;
        }

        bool hasHumidity = TryGetHumidity(metrics, "humidity", out double humidity);
        if (hasHumidity)
        {
            AddDewPoint(metrics, "dewptf", temperature, humidity);
        }

        if (metrics.ContainsKey("feelslike"))
        {
            return;
        }

        // Select wind chill for cold, windy readings and heat index for hot readings with valid humidity.
        if (temperature <= 50 && metrics.TryGetValue("windspeedmph", out double wind) && wind > 3)
        {
            double windFactor = Math.Pow(wind, 0.16);
            metrics.Add("feelslike", 35.74 + 0.6215 * temperature - 35.75 * windFactor
                + 0.4275 * temperature * windFactor);
        }
        else if (temperature >= 80 && hasHumidity)
        {
            // Keep the outdoor heat-index estimate at least as warm as the measured air temperature.
            metrics.Add("feelslike", Math.Max(temperature, HeatIndex(temperature, humidity)));
        }
        else
        {
            metrics.Add("feelslike", temperature);
        }
    }

    // National Weather Service heat index regression and humidity adjustments.
    /// <summary>Calculates apparent temperature in degrees Fahrenheit using the National Weather Service method.</summary>
    private static double HeatIndex(double temperature, double humidity)
    {
        // Use the simpler estimate before deciding whether to apply the full regression.
        double preliminary = (temperature + 61 + (temperature - 68) * 1.2 + humidity * 0.094) / 2;
        if ((preliminary + temperature) / 2 < 80)
        {
            return preliminary;
        }

        double t = temperature;
        double h = humidity;
        double tSquared = t * t;
        double hSquared = h * h;
        double index = -42.379 + 2.04901523 * t + 10.14333127 * h - 0.22475541 * t * h
            - 0.00683783 * tSquared - 0.05481717 * hSquared + 0.00122874 * tSquared * h
            + 0.00085282 * t * hSquared - 0.00000199 * tSquared * hSquared;
        if (h < 13 && t is <= 112)
        {
            index -= (13 - h) / 4 * Math.Sqrt((17 - Math.Abs(t - 95)) / 17);
        }
        else if (h > 85 && t is <= 87)
        {
            index += (h - 85) / 10 * (87 - t) / 5;
        }

        return index;
    }
}