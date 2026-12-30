namespace MJCS.StationView.Models.Forecast;

/// <summary>A single NWS daytime or nighttime forecast period.</summary>
/// <param name="name">The provider label for the forecast period.</param>
/// <param name="startTime">The inclusive start time of the forecast period.</param>
/// <param name="endTime">The end time of the forecast period.</param>
/// <param name="isDaytime">Whether the period represents daytime conditions.</param>
/// <param name="temperature">The forecast temperature in the specified temperature unit.</param>
/// <param name="temperatureUnit">The unit used for the forecast temperature.</param>
/// <param name="windSpeed">The provider description of the forecast wind speed or range.</param>
/// <param name="windDirection">The forecast wind direction as a compass label.</param>
/// <param name="shortForecast">The short description of the expected conditions.</param>
/// <param name="detailedForecast">The detailed description of the expected conditions.</param>
/// <param name="probabilityOfPrecipitation">The nullable precipitation probability for the period.</param>
public sealed class ForecastPeriod(string name, DateTimeOffset startTime, DateTimeOffset endTime, bool isDaytime, double temperature, string temperatureUnit, string windSpeed, string windDirection, string shortForecast, string detailedForecast, ForecastProbability probabilityOfPrecipitation)
{
    /// <summary>The provider label for the forecast period.</summary>
    public string Name { get; init; } = name;

    /// <summary>The inclusive start time of the forecast period.</summary>
    public DateTimeOffset StartTime { get; init; } = startTime;

    /// <summary>The end time of the forecast period.</summary>
    public DateTimeOffset EndTime { get; init; } = endTime;

    /// <summary>Whether the period represents daytime conditions.</summary>
    public bool IsDaytime { get; init; } = isDaytime;

    /// <summary>The forecast temperature in the specified temperature unit.</summary>
    public double Temperature { get; init; } = temperature;

    /// <summary>The unit used for the forecast temperature.</summary>
    public string TemperatureUnit { get; init; } = temperatureUnit;

    /// <summary>The provider description of the forecast wind speed or range.</summary>
    public string WindSpeed { get; init; } = windSpeed;

    /// <summary>The forecast wind direction as a compass label.</summary>
    public string WindDirection { get; init; } = windDirection;

    /// <summary>The short description of the expected conditions.</summary>
    public string ShortForecast { get; init; } = shortForecast;

    /// <summary>The detailed description of the expected conditions.</summary>
    public string DetailedForecast { get; init; } = detailedForecast;

    /// <summary>The nullable precipitation probability for the period.</summary>
    public ForecastProbability ProbabilityOfPrecipitation { get; init; } = probabilityOfPrecipitation;
}