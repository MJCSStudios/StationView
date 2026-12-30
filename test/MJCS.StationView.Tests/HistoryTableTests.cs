using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using MJCS.StationView.Models.History;
using MJCS.StationView.Models.Readings;
using MJCS.StationView.Persistence;
using MJCS.StationView.Web;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;

namespace MJCS.StationView.Tests;

/// <summary>Checks full-resolution table aggregates and station-local date selection.</summary>
public sealed class HistoryTableTests
{
    /// <summary>Empty databases expose no selectable dates or summary measurements.</summary>
    [Fact]
    public void EmptyDatabaseHasNoTableData()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        Assert.Empty(store.AvailableDates(TimeZoneInfo.Utc));
        Assert.Equivalent(new ArchiveStatistics(0, 0), store.ArchiveStatistics(TimeZoneInfo.Utc));
        GridReport report = store.GridReport(new DateOnly(2026, 1, 1), new DateOnly(2026, 1, 2), TimeZoneInfo.Utc);
        Assert.Equal(0, report.Summary.Count);
        Assert.Empty(report.Summary.Metrics);
        Assert.Empty(report.Days);
        Assert.Empty(store.GridDayReadings(new DateOnly(2026, 1, 1), TimeZoneInfo.Utc));
    }

    /// <summary>Local-day boundaries include the repeated daylight-saving hour and exclude the next midnight.</summary>
    [Fact]
    public void TableAggregatesRespectLocalDatesSparseMetricsAndCircularWind()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        TimeZoneInfo zone = TimeZoneInfo.FindSystemTimeZoneById("America/Los_Angeles");
        long first = Save("2026-11-01T07:30:00Z", 10, 350, 5);
        long second = Save("2026-11-02T07:30:00Z", 20, 10, 5);
        long third = Save("2026-11-02T07:45:00Z", 5, 0, 4);
        Save("2026-11-02T08:00:00Z", 99, 90, 50);
        long old = DateTimeOffset.Parse("2020-01-03T12:00:00Z").ToUnixTimeSeconds();
        store.Save(old, old, new Dictionary<string, double> { ["uv"] = 1 });
        List<DateOnly> dates = store.AvailableDates(zone);
        Assert.Equal(new[] { new DateOnly(2020, 1, 3), new DateOnly(2026, 11, 1), new DateOnly(2026, 11, 2) }, dates);

        Assert.Equivalent(new ArchiveStatistics(3, 5), store.ArchiveStatistics(zone));

        GridReport report = store.GridReport(new DateOnly(2026, 11, 1), new DateOnly(2026, 11, 1), zone);
        Assert.Equal(3, report.Summary.Count);
        Assert.Single(report.Days);
        GridStatistics temperature = report.Summary.Metrics["tempf"];
        Assert.Equal(35d / 3, temperature.Average, 8);
        Assert.Equal(20, temperature.High);
        Assert.Equal(second, temperature.HighTime);
        Assert.Equal(5, temperature.Low);
        Assert.Equal(third, temperature.LowTime);
        Assert.Equal(first, report.Summary.Metrics["temp2f"].HighTime);
        double direction = report.Summary.Metrics["winddir"].Average;
        Assert.True(direction < .01 || direction > 359.99);
        Assert.Contains("dewptf", report.Summary.Metrics);
        List<Reading> readings = store.GridDayReadings(new DateOnly(2026, 11, 1), zone);
        Assert.Equal(new[] { first, second, third }, readings.Select(reading => reading.Time));
        Assert.All(readings, reading => Assert.Contains("feelslike", reading.Metrics));

        long Save(string time, double temperature, double direction, double extra)
        {
            long stamp = DateTimeOffset.Parse(time).ToUnixTimeSeconds();
            store.Save(stamp, stamp, new Dictionary<string, double> { ["tempf"] = temperature, ["humidity"] = 50, ["winddir"] = direction, ["temp2f"] = extra });
            return stamp;
        }
    }

    /// <summary>The APIs validate real dates and return complete daily samples and aggregates.</summary>
    [Fact]
    public async Task TableEndpointsOnlyAcceptDatesPresentInDatabase()
    {
        using TemporaryDatabase database = new();
        await using TableApplication application = new(database.Path);
        using HttpClient client = application.CreateClient();
        WeatherStore store = application.Services.GetRequiredService<WeatherStore>();
        long first = DateTimeOffset.Parse("2026-11-01T12:00:00Z").ToUnixTimeSeconds();
        long last = DateTimeOffset.Parse("2026-11-03T12:00:00Z").ToUnixTimeSeconds();
        store.Save(first, first, new Dictionary<string, double> { ["tempf"] = 60 });
        store.Save(last, last, new Dictionary<string, double> { ["tempf"] = 70 });
        CancellationToken token = TestContext.Current.CancellationToken;
        JsonObject catalog = (await client.GetFromJsonAsync<JsonObject>("/api/weather/dates", token))!;
        Assert.Equal("America/Los_Angeles", catalog["timeZone"]!.GetValue<string>());
        Assert.Equal(new[] { "2026-11-01", "2026-11-03" }, catalog["dates"]!.AsArray().Select(date => date!.GetValue<string>()));
        JsonObject report = (await client.GetFromJsonAsync<JsonObject>("/api/weather/table?start=2026-11-01&end=2026-11-03", token))!;
        Assert.Equal(2, report["summary"]!["count"]!.GetValue<int>());
        Assert.Equal(65, report["summary"]!["metrics"]!["tempf"]!["average"]!.GetValue<double>());
        Assert.Equal(2, report["days"]!.AsArray().Count);
        JsonArray rows = (await client.GetFromJsonAsync<JsonArray>("/api/weather/table/day?date=2026-11-01", token))!;
        Assert.Equal(first, Assert.Single(rows)!["time"]!.GetValue<long>());

        foreach (string path in new[]
        {
            "/api/weather/table?start=invalid&end=2026-11-03",
            "/api/weather/table?start=2026-11-02&end=2026-11-03",
            "/api/weather/table?start=2026-11-01&end=invalid",
            "/api/weather/table?start=2026-11-03&end=2026-11-01",
            "/api/weather/table/day?date=2026-11-02",
            "/api/weather/table/day?date=invalid"
        })
        {
            using HttpResponseMessage response = await client.GetAsync(path, token);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        }
    }

    /// <summary>Creates a test host with an isolated database and a DST-aware station calendar.</summary>
    private sealed class TableApplication(string databasePath) : WebApplicationFactory<WeatherSettings>
    {
        /// <summary>Supplies the test database and reporting time zone.</summary>
        /// <param name="builder">The test application's host builder.</param>
        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.ConfigureAppConfiguration((_, configuration) =>
                configuration.AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["Weather:Database"] = databasePath,
                    ["Weather:StationIp"] = null,
                    ["Weather:TimeZone"] = "America/Los_Angeles"
                }));
        }
    }
}