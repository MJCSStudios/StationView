using System.Globalization;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using MJCS.StationView.Models.Station;
using MJCS.StationView.Models.Weather;
using MJCS.StationView.Persistence;
using MJCS.StationView.Web;
using MJCS.StationView.Web.Endpoints;
using System.Net;
using System.Net.Http.Json;
using System.Reflection;
using System.Text.Json.Nodes;

namespace MJCS.StationView.Tests;

public sealed class LocationTests
{
    [Theory]
    [InlineData("2026-03-20T12:00:00Z", 0, 0, true)]
    [InlineData("2026-03-20T00:00:00Z", 0, 0, false)]
    [InlineData("2026-03-20T05:50:00Z", 0, 0, false)]
    [InlineData("2026-03-20T06:20:00Z", 0, 0, true)]
    [InlineData("2026-03-20T12:00:00Z", 0, 180, false)]
    [InlineData("2026-03-20T00:00:00Z", 0, -180, true)]
    [InlineData("2026-06-21T00:00:00Z", 90, 0, true)]
    [InlineData("2026-12-21T12:00:00Z", 90, 0, false)]
    [InlineData("2026-06-21T12:00:00Z", -90, 0, false)]
    [InlineData("2024-02-29T12:00:00Z", 0, 0, true)]
    public void SolarPositionHandlesDayNightLongitudeLeapYearsAndPolarConditions(string time, double latitude, double longitude, bool expected)
    {
        Assert.Equal(expected, SolarPosition.IsDaylight(DateTimeOffset.Parse(time, CultureInfo.InvariantCulture), new StationLocation(latitude, longitude)));
        // Equivalent instants retain their result regardless of presentation time zone.
        Assert.Equal(expected, SolarPosition.IsDaylight(DateTimeOffset.Parse(time, CultureInfo.InvariantCulture).ToOffset(TimeSpan.FromHours(-8)),
            new StationLocation(latitude, longitude)));
    }

    [Fact]
    public async Task LocationPersistsAcrossClientsAndModelChangesAndCanBeCleared()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> app = new WebApplicationFactory<WeatherSettings>().WithWebHostBuilder(builder =>
            builder.ConfigureAppConfiguration((_, configuration) => configuration.AddInMemoryCollection(
                new Dictionary<string, string?> { ["Weather:Database"] = database.Path })));
        using HttpClient client = app.CreateClient();
        CancellationToken token = TestContext.Current.CancellationToken;
        JsonObject initial = (await client.GetFromJsonAsync<JsonObject>("/api/weather/current", token))!;
        Assert.Null(initial["location"]);
        Assert.Null(initial["isDaytime"]);
        foreach (StationLocation location in new StationLocation[] { new(34.05, -118.25), new(0, 0), new(-90, 180), new(90, -180) })
        {
            using HttpResponseMessage response = await client.PutAsJsonAsync("/api/settings/location", new { latitude = location.Latitude, longitude = location.Longitude }, token);
            Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
            WeatherStore reopened = new(database.Path);
            Assert.Equivalent(location, reopened.Location());
            JsonObject current = (await client.GetFromJsonAsync<JsonObject>("/api/weather/current", token))!;
            Assert.Equal(location.Latitude, current["location"]!["latitude"]!.GetValue<double>());
            Assert.Equal(SolarPosition.IsDaylight(DateTimeOffset.FromUnixTimeSeconds(current["until"]!.GetValue<long>()),
                location), current["isDaytime"]!.GetValue<bool>());
        }
        using HttpResponseMessage model = await client.PutAsJsonAsync("/api/settings", new { model = "WS-5000" }, token);
        JsonObject settings = (await client.GetFromJsonAsync<JsonObject>("/api/settings", token))!;
        Assert.Equal(90, settings["location"]!["latitude"]!.GetValue<double>());
        Assert.Equal("WS-5000", settings["model"]!.GetValue<string>());

        foreach (object invalid in new object[] {
            new { latitude = (double?)34, longitude = (double?)null },
            new { latitude = (double?)null, longitude = (double?)-118 },
            new { latitude = (double?)91, longitude = (double?)0 },
            new { latitude = (double?)-91, longitude = (double?)0 },
            new { latitude = (double?)0, longitude = (double?)181 },
            new { latitude = (double?)0, longitude = (double?)-181 } })
        {
            using HttpResponseMessage rejected = await client.PutAsJsonAsync("/api/settings/location", invalid, token);
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            Assert.Equivalent(new StationLocation(90, -180), new WeatherStore(database.Path).Location());
        }
        using HttpResponseMessage cleared = await client.PutAsJsonAsync("/api/settings/location",
            new { latitude = (double?)null, longitude = (double?)null }, token);
        Assert.Equal(HttpStatusCode.NoContent, cleared.StatusCode);
        Assert.Null(new WeatherStore(database.Path).Location());
    }

    [Fact]
    public void NonfiniteCoordinatesAreRejectedBeforeStorage()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        MethodInfo handler = typeof(SettingsEndpoints).GetMethod("SetLocation", BindingFlags.Static | BindingFlags.NonPublic)!;
        foreach (StationLocationUpdate update in new[] {
            new StationLocationUpdate(double.NaN, 0), new StationLocationUpdate(0, double.PositiveInfinity) })
        {
            Microsoft.AspNetCore.Http.IStatusCodeHttpResult result =
                (Microsoft.AspNetCore.Http.IStatusCodeHttpResult)handler.Invoke(null, [update, store])!;
            Assert.Equal(400, result.StatusCode);
            Assert.Null(store.Location());
        }
    }
}