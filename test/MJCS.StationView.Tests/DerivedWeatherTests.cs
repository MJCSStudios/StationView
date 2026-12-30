using MJCS.StationView.Models.Weather;

namespace MJCS.StationView.Tests;

public sealed class DerivedWeatherTests
{
    [Theory]
    [InlineData(68, 50, 0, 68, 48.7)]
    [InlineData(32, 50, 10, 23.7, 15.6)]
    [InlineData(95, 60, 2, 113.1, 78.9)]
    [InlineData(68, 100, 0, 68, 68)]
    public void DerivesOutdoorConditions(double temperature, double humidity, double wind,
        double feelsLike, double dewPoint)
    {
        Dictionary<string, double> sample = new()
        {
            ["tempf"] = temperature, ["humidity"] = humidity, ["windspeedmph"] = wind
        };

        Assert.False(DerivedWeather.AddMissingValues(sample));
        Assert.InRange(sample["feelslike"], feelsLike - .2, feelsLike + .2);
        Assert.InRange(sample["dewptf"], dewPoint - .2, dewPoint + .2);
    }

    [Fact]
    public void DerivesShelteredReadingsWithoutOutdoorTemperature()
    {
        Dictionary<string, double> sample = new()
        {
            ["tempinf"] = 69.6, ["humidityin"] = 40, ["temp1f"] = 68.9, ["humidity1"] = 56
        };
        DerivedWeather.AddMissingValues(sample);

        Assert.InRange(sample["dewptinf"], 43, 45);
        Assert.Equal(68.14, sample["feelslikein"], 2);
        Assert.InRange(sample["dewpt1f"], 51, 53);
        Assert.Equal(68.12, sample["heatindex1f"], 2);
        Assert.False(sample.ContainsKey("dewptf"));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(.174)]
    public void UsesHourlyRainfallAsEstimatedRate(double hourlyRain)
    {
        Dictionary<string, double> sample = new() { ["hourlyrainin"] = hourlyRain };

        Assert.True(DerivedWeather.AddMissingValues(sample));
        Assert.Equal(hourlyRain, sample["rainratein"]);
    }

    [Fact]
    public void PreservesReportedValues()
    {
        Dictionary<string, double> sample = new()
        {
            ["tempf"] = 68, ["humidity"] = 50, ["feelslike"] = 71.123, ["dewptf"] = 45.678,
            ["tempinf"] = 69.6, ["humidityin"] = 40, ["feelslikein"] = 68.789, ["dewptinf"] = 43.432,
            ["temp1f"] = 68.9, ["humidity1"] = 56, ["heatindex1f"] = 68.229, ["dewpt1f"] = 52.432,
            ["hourlyrainin"] = .174, ["rainratein"] = .345
        };
        KeyValuePair<string, double>[] expected = sample.ToArray();

        Assert.False(DerivedWeather.AddMissingValues(sample));
        Assert.Equal(expected, sample.ToArray());
    }

    [Theory]
    [InlineData(100, 10, 94.12)]
    [InlineData(85, 90, 101.78)]
    [InlineData(115, 10, 109.99)]
    [InlineData(90, 90, 121.90)]
    [InlineData(80, 5, 77.94)]
    public void AppliesHeatIndexAdjustmentsOnlyWithinTheirTemperatureLimits(double temperature, double humidity, double expected)
    {
        Dictionary<string, double> sample = new()
        {
            ["temp1f"] = temperature, ["humidity1"] = humidity
        };

        DerivedWeather.AddMissingValues(sample);

        Assert.Equal(expected, sample["heatindex1f"], 2);
    }


    [Fact]
    public void SkipsInvalidInputsAndUsesAmbientTemperatureWhenAppropriate()
    {
        Dictionary<string, double> sample = new()
        {
            ["tempf"] = 70, ["humidity"] = 0, ["tempinf"] = 200, ["humidityin"] = 50,
            ["temp1f"] = 72, ["humidity1"] = 101, ["hourlyrainin"] = -1
        };

        Assert.False(DerivedWeather.AddMissingValues(sample));
        Assert.Equal(70, sample["feelslike"]);
        Assert.DoesNotContain("dewptf", sample);
        Assert.DoesNotContain("dewptinf", sample);
        Assert.DoesNotContain("heatindex1f", sample);
        Assert.DoesNotContain("rainratein", sample);
    }

    [Theory]
    [InlineData("dewptf", "tempf,humidity")]
    [InlineData("feelslike", "tempf,humidity,windspeedmph")]
    [InlineData("dewptinf", "tempinf,humidityin")]
    [InlineData("feelslikein", "tempinf,humidityin")]
    [InlineData("dewpt1f", "temp1f,humidity1")]
    [InlineData("heatindex1f", "temp1f,humidity1")]
    [InlineData("rainratein", "hourlyrainin")]
    [InlineData("tempf", "")]
    public void ListsDependenciesForEachDerivedMeasurement(string key, string expected)
    {
        Assert.Equal(expected.Length == 0 ? [] : expected.Split(','), DerivedWeather.Dependencies(key));
    }
    [Theory]
    [InlineData(-101)]
    [InlineData(161)]
    public void IgnoresTemperaturesOutsideTheSupportedCalculationLimits(double temperature)
    {
        Dictionary<string, double> sample = new() { ["tempf"] = temperature, ["humidity"] = 50 };
        DerivedWeather.AddMissingValues(sample);
        Assert.False(sample.ContainsKey("dewptf"));
        Assert.False(sample.ContainsKey("feelslike"));
    }
}