using Microsoft.Extensions.Configuration;
using System.Net;
using MJCS.StationView.Web;

namespace MJCS.StationView.Tests;

public sealed class WeatherSettingsTests
{
    [Fact]
    public void LoadsDefaultsRelativeToContentRoot()
    {
        string root = Path.GetFullPath("stationview");
        WeatherSettings settings = WeatherSettings.Load(new ConfigurationBuilder().Build(), root);

        Assert.Null(settings.AllowedStationIp);
        Assert.Equal(60, settings.UploadIntervalSeconds);
        Assert.Equal(Path.Combine(root, "data", "weather.sqlite"), settings.DatabasePath);
        Assert.Equal("America/Los_Angeles", settings.TimeZone.Id);
    }

    [Fact]
    public void ResolvesConfiguredIpIntervalDatabaseAndTimeZone()
    {
        string path = Path.GetFullPath("custom.sqlite");
        IConfiguration configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Weather:StationIp"] = "192.0.2.20",
            ["Weather:UploadIntervalSeconds"] = "42",
            ["Weather:Database"] = path,
            ["Weather:TimeZone"] = "UTC"
        }).Build();

        WeatherSettings settings = WeatherSettings.Load(configuration, Path.GetFullPath("stationview"));

        Assert.Equal(IPAddress.Parse("192.0.2.20").MapToIPv6(), settings.AllowedStationIp);
        Assert.Equal(42, settings.UploadIntervalSeconds);
        Assert.Equal(path, settings.DatabasePath);
        Assert.Equal(TimeZoneInfo.Utc, settings.TimeZone);
    }
}