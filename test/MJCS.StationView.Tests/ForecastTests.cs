using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using MJCS.StationView.Models.Forecast;
using MJCS.StationView.Models.Station;
using MJCS.StationView.Persistence;
using MJCS.StationView.Web;
using MJCS.StationView.Web.Forecast;
using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace MJCS.StationView.Tests;

/// <summary>Verifies hourly provider access, durable offline behavior, and cache-only HTTP responses.</summary>
public sealed class ForecastTests
{
    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now = DateTimeOffset.Parse("2026-11-30T12:00:00Z", CultureInfo.InvariantCulture);
        public Action Tick = () => { };
        public override DateTimeOffset GetUtcNow() => Now;
        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            Tick = () => callback(state);
            return new ManualTimer();
        }
        private sealed class ManualTimer : ITimer
        {
            public bool Change(TimeSpan dueTime, TimeSpan period) => true;
            public void Dispose() { }
            public ValueTask DisposeAsync() => ValueTask.CompletedTask;
        }
    }

    private sealed class Provider(Clock clock) : HttpMessageHandler
    {
        public int Calls;
        public string Mode = "ok";
        public Action OnRequest = () => { };
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Calls++;
            OnRequest();
            cancellationToken.ThrowIfCancellationRequested();
            string text = request.RequestUri!.AbsolutePath.StartsWith("/points/")
                ? JsonSerializer.Serialize(new { properties = new {
                    forecast = Mode == "host" ? "https://other.invalid/forecast" : Mode == "scheme" ? "http://api.weather.gov/forecast" : "https://api.weather.gov/gridpoints/SGX/1,1/forecast",
                    forecastHourly = "https://api.weather.gov/gridpoints/SGX/1,1/forecast/hourly" } })
                : Mode == "invalid" ? "invalid" : JsonSerializer.Serialize(new { properties = new {
                    updateTime = clock.Now,
                    periods = Mode == "empty" ? Array.Empty<ForecastPeriod>() : new[] { Period(clock.Now, Mode == "period" ? clock.Now : clock.Now.AddHours(12)) }
                } });
            return Task.FromResult(new HttpResponseMessage(Mode == "offline" || (Mode == "hourly-offline" && request.RequestUri.AbsolutePath.EndsWith("/hourly")) ? HttpStatusCode.ServiceUnavailable : HttpStatusCode.OK)
                { Content = new StringContent(text) });
        }
    }

    private static ForecastPeriod Period(DateTimeOffset start, DateTimeOffset end) =>
        new("Today", start, end, true, 65, "F", "5 mph", "W", "Sunny", "Sunny with light winds.", new ForecastProbability(10));

    [Fact]
    public async Task CacheIsHourlyDurableLocationSpecificAndRetainsGoodDataOffline()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        Clock clock = new();
        using Provider provider = new(clock);
        using HttpClient http = new(provider);
        using ForecastService service = new(store, http, clock, NullLogger<ForecastService>.Instance);
        CancellationToken token = TestContext.Current.CancellationToken;
        Assert.Equal("location-required", service.Snapshot().Status);
        await service.RefreshAsync(token);
        Assert.Equal(0, provider.Calls);
        store.SetLocation(new StationLocation(33.87, -117.92));
        Assert.Equal("unavailable", service.Snapshot().Status);
        await Task.WhenAll(service.RefreshAsync(token), service.RefreshAsync(token));
        Assert.Equal(4, provider.Calls);
        Assert.Equal("ready", service.Snapshot().Status);
        Assert.Single(service.Snapshot().Periods);
        using ForecastService reopened = new(new WeatherStore(database.Path), http, clock, NullLogger<ForecastService>.Instance);
        await reopened.RefreshAsync(token);
        Assert.Equal(4, provider.Calls);
        clock.Now = clock.Now.AddHours(1);
        provider.Mode = "offline";
        await service.RefreshAsync(token);
        Assert.Equal("stale", service.Snapshot().Status);
        await service.RefreshAsync(token);
        Assert.Equal(6, provider.Calls);
        // Retries grow from five minutes to a maximum of one hour without deleting the cached forecast.
        for (int attempt = 0; attempt < 7; attempt++)
        {
            clock.Now = clock.Now.AddHours(1);
            await service.RefreshAsync(token);
        }
        Assert.Single(service.Snapshot().Periods);
        clock.Now = clock.Now.AddHours(6);
        Assert.Empty(service.Snapshot().Periods);
        Assert.Equal("unavailable", service.Snapshot().Status);
        store.SetLocation(new StationLocation(34, -118));
        Assert.Empty(service.Snapshot().Periods);
        provider.Mode = "ok";
        await service.RefreshAsync(token);
        Assert.Equal("ready", service.Snapshot().Status);
        store.SetLocation(null);
        Assert.Equal("location-required", service.Snapshot().Status);
    }

    [Theory]
    [InlineData("host")]
    [InlineData("scheme")]
    [InlineData("period")]
    [InlineData("invalid")]
    [InlineData("empty")]
    public async Task BadProviderResponsesDoNotCreateOrReplaceCache(string mode)
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        store.SetLocation(new StationLocation(0, 0));
        Clock clock = new();
        using Provider provider = new(clock) { Mode = mode };
        using HttpClient http = new(provider);
        using ForecastService service = new(store, http, clock, NullLogger<ForecastService>.Instance);
        await service.RefreshAsync(TestContext.Current.CancellationToken);
        Assert.Equal("unavailable", service.Snapshot().Status);
        provider.Mode = "ok";
        clock.Now = clock.Now.AddMinutes(5);
        await service.RefreshAsync(TestContext.Current.CancellationToken);
        Assert.Equal("ready", service.Snapshot().Status);
    }

    [Fact]
    public async Task InvalidPeriodAndCancellationAreHandledWithoutPoisoningTheCache()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        store.SetLocation(new StationLocation(0, 0));
        Clock clock = new();
        using Provider provider = new(clock);
        using HttpClient http = new(provider);
        using ForecastService service = new(store, http, clock, NullLogger<ForecastService>.Instance);
        using CancellationTokenSource cancelled = new();
        cancelled.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => service.RefreshAsync(cancelled.Token));
        using CancellationTokenSource duringRequest = new();
        provider.OnRequest = () => duringRequest.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => service.RefreshAsync(duringRequest.Token));
        provider.OnRequest = () => { };
        await service.StartAsync(TestContext.Current.CancellationToken);
        for (int attempt = 0; attempt < 100 && service.Snapshot().Status != "ready"; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }
        clock.Now = clock.Now.AddHours(1);
        int previousCalls = provider.Calls;
        clock.Tick();
        for (int attempt = 0; attempt < 100 && provider.Calls == previousCalls; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }
        Assert.True(provider.Calls > previousCalls);
        await service.StopAsync(TestContext.Current.CancellationToken);
        Assert.Equal("ready", service.Snapshot().Status);
    }

    [Fact]
    public async Task ForecastEndpointOnlyReadsCache()
    {
        using TemporaryDatabase database = new();
        await using WebApplicationFactory<WeatherSettings> application = new WebApplicationFactory<WeatherSettings>().WithWebHostBuilder(builder =>
            builder.ConfigureAppConfiguration((_, configuration) => configuration.AddInMemoryCollection(
                new Dictionary<string, string?> { ["Weather:Database"] = database.Path })));
        using HttpClient client = application.CreateClient();
        ForecastSnapshot snapshot = (await client.GetFromJsonAsync<ForecastSnapshot>("/api/forecast", TestContext.Current.CancellationToken))!;
        Assert.Equal("location-required", snapshot.Status);
        Assert.Empty(snapshot.Periods);
        ForecastSnapshot hourly = (await client.GetFromJsonAsync<ForecastSnapshot>("/api/forecast/hourly", TestContext.Current.CancellationToken))!;
        Assert.Equal("location-required", hourly.Status);
    }

    [Fact]
    public async Task HourlyCacheRemainsIndependentWhenOneFeedFails()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        store.SetLocation(new StationLocation(0, 0));
        Clock clock = new();
        using Provider provider = new(clock);
        using HttpClient http = new(provider);
        using ForecastService service = new(store, http, clock, NullLogger<ForecastService>.Instance);
        await service.RefreshAsync(TestContext.Current.CancellationToken);
        Assert.Equal("ready", service.Snapshot(true).Status);
        DateTimeOffset? original = service.Snapshot(true).FetchedAt;
        clock.Now = clock.Now.AddHours(1);
        provider.Mode = "hourly-offline";
        await service.RefreshAsync(TestContext.Current.CancellationToken);
        Assert.Equal("ready", service.Snapshot().Status);
        Assert.Equal("stale", service.Snapshot(true).Status);
        Assert.Equal(original, service.Snapshot(true).FetchedAt);
        Assert.NotEqual(original, service.Snapshot().FetchedAt);
        using ForecastService reopened = new(new WeatherStore(database.Path), http, clock, NullLogger<ForecastService>.Instance);
        Assert.Single(reopened.Snapshot(true).Periods);
    }
}