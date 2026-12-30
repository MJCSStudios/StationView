using MJCS.StationView.Models.Weather;

namespace MJCS.StationView.Tests;

public sealed class SensorsTests
{
    [Theory]
    [InlineData("tempf", true)]
    [InlineData("dewptinf", true)]
    [InlineData("heatindex1f", true)]
    [InlineData("temp12f", true)]
    [InlineData("humidity12", true)]
    [InlineData("batt12", true)]
    [InlineData("passkey", false)]
    [InlineData("dateutc", false)]
    [InlineData("stationtype", false)]
    [InlineData("temp12", false)]
    public void ValidatesUploadMeasurements(string field, bool accepted)
    {
        Assert.Equal(accepted, Sensors.Accepts(field));
    }

    [Theory]
    [InlineData("outdoor", true)]
    [InlineData("indoor", true)]
    [InlineData("channel-1", true)]
    [InlineData("channel-1234567890", true)]
    [InlineData("channel-12345678901", false)]
    [InlineData("channel--1", false)]
    [InlineData("Bedroom", false)]
    public void ValidatesSensorIdentifiers(string sensor, bool accepted)
    {
        Assert.Equal(accepted, Sensors.IsNameable(sensor));
    }
}