using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using MJCS.StationView.Web;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json.Nodes;

namespace MJCS.StationView.Tests;

public sealed class WeatherEndpointsTests
{
    /// <summary>Header totals include all history and change after new readings arrive.</summary>
    [Fact]
    public async Task SummaryReportsStoredDaysAndEntries()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        CancellationToken token = TestContext.Current.CancellationToken;
        JsonObject empty = (await client.GetFromJsonAsync<JsonObject>("/api/weather/summary", token))!;
        Assert.Equal(0, empty["archiveStatistics"]!["days"]!.GetValue<int>());
        Assert.Equal(0, empty["archiveStatistics"]!["entries"]!.GetValue<long>());
        await client.GetStringAsync("/data/report/?dateutc=2025-05-12T12:00:00Z&tempf=60", token);
        await client.GetStringAsync("/data/report/?dateutc=2025-05-12T13:00:00Z&tempf=61", token);
        await client.GetStringAsync("/data/report/?dateutc=2025-05-14T12:00:00Z&tempf=62", token);
        JsonObject populated = (await client.GetFromJsonAsync<JsonObject>("/api/weather/summary", token))!;
        Assert.Equal(2, populated["archiveStatistics"]!["days"]!.GetValue<int>());
        Assert.Equal(3, populated["archiveStatistics"]!["entries"]!.GetValue<long>());
    }
    [Fact]
    public async Task DashboardServesItsPageAndAssets()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();

        Assert.Contains("<title>StationView</title>", await client.GetStringAsync("/", TestContext.Current.CancellationToken));
        Assert.Contains("#quick-view-readings", await client.GetStringAsync("/style.css", TestContext.Current.CancellationToken));
        string bundle = await client.GetStringAsync("/weather-dashboard.js", TestContext.Current.CancellationToken);
        Assert.Contains("function renderQuickView()", bundle);
        Assert.Contains("function renderChart(", bundle);
    }

    [Fact]
    public async Task AcceptsBothGetFormatsAndPostWithDocumentedPrecedence()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        CancellationToken token = TestContext.Current.CancellationToken;
        string time = Uri.EscapeDataString(DateTimeOffset.UtcNow.AddMinutes(-2).ToString("yyyy-MM-dd HH:mm:ss"));
        Assert.Equal("success", await client.GetStringAsync($"/data/report/?dateutc={time}&TEMPF=63&humidity=65&passkey=secret", token));
        Assert.Equal("success", await client.GetStringAsync($"/data/report/stationtype=demo&dateutc={time}&tempf=60&windspeedmph=5?tempf=64", token));
        using FormUrlEncodedContent form = new(new Dictionary<string, string>
        {
            ["dateutc"] = Uri.UnescapeDataString(time), ["tempf"] = "69", ["hourlyrainin"] = ".2"
        });
        using HttpResponseMessage upload = await client.PostAsync("/data/report/?tempf=68", form, token);
        Assert.Equal(HttpStatusCode.OK, upload.StatusCode);
        JsonObject data = await ReadWeather(client, 24);
        JsonObject latest = data["latest"]!.AsObject();
        JsonObject metrics = latest["metrics"]!.AsObject();
        Assert.Single(data["history"]!.AsArray());
        Assert.Equal(69, metrics["tempf"]!.GetValue<double>());
        Assert.Equal(65, metrics["humidity"]!.GetValue<double>());
        Assert.Equal(5, metrics["windspeedmph"]!.GetValue<double>());
        Assert.Equal(.2, metrics["rainratein"]!.GetValue<double>());
        Assert.True(latest["rainRateEstimated"]!.GetValue<bool>());
        Assert.False(metrics.ContainsKey("passkey"));
    }

    [Fact]
    public async Task RejectsUnsupportedUploadsAndFallsBackFromInvalidClock()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        CancellationToken token = TestContext.Current.CancellationToken;
        using HttpResponseMessage invalid = await client.GetAsync("/data/report/?tempf=NaN&tempinf=invalid&passkey=test", token);
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        using StringContent json = new("{}", Encoding.UTF8, "application/json");
        using HttpResponseMessage unsupported = await client.PostAsync("/data/report/", json, token);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, unsupported.StatusCode);
        Assert.Equal("success", await client.GetStringAsync("/data/report/?dateutc=2099-01-01T12:00:00Z&tempf=72", token));
        JsonObject reading = (await ReadWeather(client, 1))["latest"]!.AsObject();
        Assert.Equal(reading["received"]!.GetValue<long>(), reading["time"]!.GetValue<long>());
    }

    [Fact]
    public async Task RejectsUploadsFromUnconfiguredSource()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database, "192.0.2.10");
        using HttpClient client = application.CreateClient();
        using HttpResponseMessage denied = await client.GetAsync("/data/report/?tempf=65", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        Assert.Null((await ReadWeather(client, 1))["latest"]);
    }

    [Theory]
    [InlineData(0, 0)]
    [InlineData(168, 0)]
    [InlineData(720, 1800)]
    [InlineData(2160, 3600)]
    [InlineData(8760, 7200)]
    [InlineData(20000, 7200)]
    public async Task SelectsHistoryResolutionAndExposesUploadSettings(int hours, int bucketSeconds)
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();

        JsonObject data = await ReadWeather(client, hours);

        Assert.Equal(bucketSeconds, data["bucketSeconds"]!.GetValue<int>());
        Assert.Equal(42, data["uploadIntervalSeconds"]!.GetValue<int>());
        Assert.Equal(126, data["staleAfterSeconds"]!.GetValue<long>());
        Assert.Empty(data["history"]!.AsArray());
    }

    [Fact]
    public async Task ValidatesSavesAndClearsSensorNameOverrides()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        CancellationToken token = TestContext.Current.CancellationToken;
        const string path = "/api/sensor-names/channel-1";
        using HttpResponseMessage unknown = await client.PutAsJsonAsync("/api/sensor-names/unknown", new { name = "Bedroom" }, token);
        using HttpResponseMessage tooLong = await client.PutAsJsonAsync(path, new { name = new string('x', 41) }, token);
        using HttpResponseMessage control = await client.PutAsJsonAsync(path, new { name = "Bed\nroom" }, token);
        Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, control.StatusCode);
        using HttpResponseMessage saved = await client.PutAsJsonAsync(path, new { name = "  Bedroom  " }, token);
        Assert.Equal(HttpStatusCode.NoContent, saved.StatusCode);
        Assert.Equal("Bedroom", (await ReadWeather(client, 1))["sensorNames"]!["channel-1"]!.GetValue<string>());
        using HttpResponseMessage removed = await client.PutAsJsonAsync(path, new { name = "" }, token);
        Assert.Equal(HttpStatusCode.NoContent, removed.StatusCode);
        Assert.Empty((await ReadWeather(client, 1))["sensorNames"]!.AsObject());
    }

    [Theory]
    [InlineData(15, 10, 20)]
    [InlineData(30, 20, 40)]
    [InlineData(60, 45, 75)]
    public async Task AppliesMinuteCutoffsAtFullResolution(int minutes, int insideAge, int outsideAge)
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        CancellationToken token = TestContext.Current.CancellationToken;
        DateTimeOffset now = DateTimeOffset.UtcNow;

        foreach (int age in new[] { insideAge, outsideAge })
        {
            string timestamp = Uri.EscapeDataString(now.AddMinutes(-age).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"));
            Assert.Equal("success", await client.GetStringAsync($"/data/report/?dateutc={timestamp}&tempf={age}", token));
        }

        JsonObject data = (await client.GetFromJsonAsync<JsonObject>($"/api/weather?hours=24&minutes={minutes}", token))!;
        JsonNode? point = Assert.Single(data["history"]!.AsArray());
        Assert.Equal(insideAge, point!["metrics"]!["tempf"]!.GetValue<double>());
        Assert.Equal(0, data["bucketSeconds"]!.GetValue<int>());
    }


    [Fact]
    public async Task CurrentAndSummaryCanBeRetrievedWithoutHistory()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        CancellationToken token = TestContext.Current.CancellationToken;
        Assert.Equal("success", await client.GetStringAsync("/data/report/?tempf=68&humidity=50&dailyrainin=1.2", token));

        JsonObject current = (await client.GetFromJsonAsync<JsonObject>("/api/weather/current", token))!;
        Assert.False(current.ContainsKey("history"));
        Assert.False(current.ContainsKey("temperatureRanges"));
        Assert.Equal(68, current["latest"]!["metrics"]!["tempf"]!.GetValue<double>());
        Assert.Equal(126, current["staleAfterSeconds"]!.GetValue<long>());

        JsonObject summary = (await client.GetFromJsonAsync<JsonObject>("/api/weather/summary", token))!;
        Assert.False(summary.ContainsKey("latest"));
        Assert.False(summary.ContainsKey("history"));
        Assert.Equal(1.2, summary["rainfallTotals"]!["year"]!.GetValue<double>());
        Assert.Equal(68, summary["temperatureRanges"]!["tempf"]!["today"]!["high"]!.GetValue<double>());
        Assert.Contains(summary["metricKeys"]!.AsArray(), key => key!.GetValue<string>() == "humidity");
    }

    [Fact]
    public async Task HistoryReturnsOnlyRequestedValuesAndPreservesDerivedRainRateProvenance()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        CancellationToken token = TestContext.Current.CancellationToken;
        DateTimeOffset now = DateTimeOffset.UtcNow;
        string old = now.AddMinutes(-20).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
        string recent = now.AddMinutes(-5).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
        Assert.Equal("success", await client.GetStringAsync($"/data/report/?dateutc={old}&tempf=70&humidity=55&rainratein=.7", token));
        Assert.Equal("success", await client.GetStringAsync($"/data/report/?dateutc={recent}&tempf=68&humidity=50&hourlyrainin=.2&uv=5", token));

        JsonObject data = (await client.GetFromJsonAsync<JsonObject>(
            "/api/weather/history?metrics=dewptf,rainratein,dewptf&minutes=15", token))!;
        Assert.False(data.ContainsKey("latest"));
        Assert.False(data.ContainsKey("rainfallTotals"));
        JsonNode? point = Assert.Single(data["history"]!.AsArray());
        Assert.False(point!.AsObject().ContainsKey("received"));
        JsonObject values = point["metrics"]!.AsObject();
        Assert.Equal(new[] { "dewptf", "rainratein" }, values.Select(metric => metric.Key).Order());
        Assert.InRange(values["dewptf"]!.GetValue<double>(), 48, 49);
        Assert.Equal(.2, values["rainratein"]!.GetValue<double>());
        Assert.True(point["rainRateEstimated"]!.GetValue<bool>());

        JsonObject reported = (await client.GetFromJsonAsync<JsonObject>(
            "/api/weather/history?metrics=rainratein&minutes=30", token))!;
        JsonNode? previous = reported["history"]!.AsArray()[0];
        Assert.Equal(.7, previous!["metrics"]!["rainratein"]!.GetValue<double>());
        Assert.False(previous.AsObject().ContainsKey("rainRateEstimated"));
    }

    [Theory]
    [InlineData("")]
    [InlineData("tempf,passkey")]
    [InlineData("tempf%27")]
    public async Task HistoryRejectsUnsupportedMetricRequests(string metrics)
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        using HttpResponseMessage response = await client.GetAsync($"/api/weather/history?metrics={metrics}", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    /// <summary>History accepts the maximum measurement count and rejects one above it.</summary>
    [Theory]
    [InlineData(64, HttpStatusCode.OK)]
    [InlineData(65, HttpStatusCode.BadRequest)]
    public async Task HistoryEnforcesMetricCountLimit(int count, HttpStatusCode expectedStatus)
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        string metrics = string.Join(',', Enumerable.Range(1, count).Select(index => $"temp{index}f"));
        using HttpResponseMessage response = await client.GetAsync($"/api/weather/history?metrics={metrics}", TestContext.Current.CancellationToken);
        Assert.Equal(expectedStatus, response.StatusCode);
    }

    [Fact]
    public async Task MissingHistoryMetricsAndNullSensorNameAreHandled()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        CancellationToken token = TestContext.Current.CancellationToken;
        using HttpResponseMessage response = await client.GetAsync("/api/weather/history", token);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        using HttpResponseMessage cleared = await client.PutAsJsonAsync("/api/sensor-names/indoor", new { name = (string?)null }, token);
        Assert.Equal(HttpStatusCode.NoContent, cleared.StatusCode);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("/another/path")]
    [InlineData("/data/report/tempf=65")]
    public async Task LegacyUploadFallsBackWhenRawTargetIsMissingOrDifferent(string? rawTarget)
    {
        using TemporaryDatabase database = new();
        MJCS.StationView.Persistence.WeatherStore store = new(database.Path);
        Microsoft.AspNetCore.Http.DefaultHttpContext context = new();
        context.RequestServices = new Microsoft.Extensions.DependencyInjection.ServiceCollection()
            .AddLogging().BuildServiceProvider();
        context.Request.Method = "GET";
        context.Connection.RemoteIpAddress = IPAddress.Parse("192.0.2.10");
        context.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpRequestFeature>()!.RawTarget = rawTarget!;

        // Invoke the handler with the same route argument supplied by legacy upload routing.
        System.Reflection.MethodInfo handler = typeof(MJCS.StationView.Web.Endpoints.StationEndpoints)
            .GetMethod("ReceiveReading", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static)!;
        WeatherSettings settings = new(IPAddress.Parse("192.0.2.10").MapToIPv6(), 60, database.Path, TimeZoneInfo.Utc);
        object result = handler.Invoke(null, [context, "tempf=65", store, settings,
            context.RequestServices.GetRequiredService<Microsoft.Extensions.Logging.ILoggerFactory>()])!;
        await (Task<Microsoft.AspNetCore.Http.IResult>)result;
        Assert.Equal(65, store.Latest()!.Metrics["tempf"]);
    }
    [Fact]
    public async Task StationModelPersistsAndValidatesSharedConfiguration()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = Start(database);
        using HttpClient client = application.CreateClient();
        CancellationToken token = TestContext.Current.CancellationToken;
        JsonObject defaults = (await client.GetFromJsonAsync<JsonObject>("/api/settings", token))!;
        Assert.Equal("WS-2902", defaults["model"]!.GetValue<string>());
        using HttpResponseMessage saved = await client.PutAsJsonAsync("/api/settings", new { model = "  WS-5000  " }, token);
        Assert.Equal(HttpStatusCode.NoContent, saved.StatusCode);
        JsonObject updated = (await client.GetFromJsonAsync<JsonObject>("/api/settings", token))!;
        Assert.Equal("WS-5000", updated["model"]!.GetValue<string>());
        MJCS.StationView.Persistence.WeatherStore reopened = new(database.Path);
        Assert.Equal("WS-5000", reopened.StationModel());
        JsonObject current = (await client.GetFromJsonAsync<JsonObject>("/api/weather/current", token))!;
        Assert.Equal("WS-5000", current["stationModel"]!.GetValue<string>());
        Assert.Equal("WS-5000", (await ReadWeather(client, 1))["stationModel"]!.GetValue<string>());

        foreach (string model in new[] { new string('x', 41), "WS-\n5000" })
        {
            using HttpResponseMessage invalid = await client.PutAsJsonAsync("/api/settings", new { model }, token);
            Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
            Assert.Equal("WS-5000", reopened.StationModel());
        }

        using HttpResponseMessage cleared = await client.PutAsJsonAsync("/api/settings", new { model = (string?)null }, token);
        Assert.Equal(HttpStatusCode.NoContent, cleared.StatusCode);
        Assert.Equal("WS-2902", reopened.StationModel());
    }
    private static WebApplicationFactory<WeatherSettings> Start(TemporaryDatabase database, string? stationIp = null) =>
        new WeatherApplication(database.Path, stationIp);

    private static async Task<JsonObject> ReadWeather(HttpClient client, int hours) =>
        (await client.GetFromJsonAsync<JsonObject>($"/api/weather?hours={hours}", TestContext.Current.CancellationToken))!;

    private sealed class WeatherApplication(string databasePath, string? stationIp) : WebApplicationFactory<WeatherSettings>
    {
        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.ConfigureAppConfiguration((_, configuration) =>
                configuration.AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["Weather:Database"] = databasePath,
                    ["Weather:StationIp"] = stationIp,
                    ["Weather:TimeZone"] = "UTC",
                    ["Weather:UploadIntervalSeconds"] = "42"
                }));
        }
    }
}