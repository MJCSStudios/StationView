using System.Globalization;
using MJCS.StationView.Models.Readings;
using MJCS.StationView.Models.Summaries;
using MJCS.StationView.Persistence;

namespace MJCS.StationView.Tests;

public sealed class WeatherStoreTests
{
    [Fact]
    public void EmptyStoreHasNoReadingsNamesOrOverviewValues()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);

        Assert.Null(store.Latest());
        Assert.Empty(store.History(0, 0));
        Assert.Empty(store.SensorNames());
        WeatherOverview overview = store.Overview(DateTimeOffset.UtcNow, TimeZoneInfo.Utc);
        Assert.Equivalent(new RainfallTotals(null, null, null), overview.Rainfall);
        Assert.Empty(overview.Temperatures);
    }

    [Fact]
    public void MergesDuplicateObservationsAndFallsBackToReceiptTime()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        store.Save(100, 105, new Dictionary<string, double> { ["tempf"] = 63, ["humidity"] = 65 });
        store.Save(100, 106, new Dictionary<string, double> { ["tempf"] = 64, ["windspeedmph"] = 5 });
        store.Save(100, 104, new Dictionary<string, double> { ["windgustmph"] = 7 });
        store.Save(null, 110, new Dictionary<string, double> { ["hourlyrainin"] = .2 });

        List<Reading> rows = store.History(0, 0);
        Assert.Equal(2, rows.Count);
        Assert.Equal(100, rows[0].Time);
        Assert.Equal(106, rows[0].Received);
        Assert.Equal(64, rows[0].Metrics["tempf"]);
        Assert.Equal(65, rows[0].Metrics["humidity"]);
        Assert.Equal(7, rows[0].Metrics["windgustmph"]);
        Assert.True(rows[0].Metrics.ContainsKey("dewptf"));
        Reading latest = Assert.IsType<Reading>(store.Latest());
        Assert.Equal(110, latest.Time);
        Assert.True(latest.RainRateEstimated);
        Assert.Equal(.2, latest.Metrics["rainratein"]);
    }

    [Fact]
    public void SamplesLatestReadingInEachBucketAndHonorsCutoff()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        foreach (long stamp in new long[] { 99, 100, 110, 119, 120, 150 })
        {
            store.Save(stamp, stamp, new Dictionary<string, double> { ["tempf"] = 70 });
        }

        Assert.Equal([100, 110, 119, 120, 150], store.History(100, 0).Select(reading => reading.Time));
        Assert.Equal([119, 120, 150], store.History(100, 20).Select(reading => reading.Time));
    }

    [Fact]
    public void TargetedHistorySamplesEachBucketAndProjectsOnlyAvailableValues()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        store.Save(100, 100, new Dictionary<string, double> { ["tempf"] = 63, ["humidity"] = 65 });
        store.Save(119, 119, new Dictionary<string, double> { ["tempf"] = 69, ["humidity"] = 60, ["hourlyrainin"] = .12 });
        store.Save(120, 120, new Dictionary<string, double> { ["tempf"] = 70, ["rainratein"] = .17 });
        store.Save(140, 140, new Dictionary<string, double> { ["uv"] = 3 });
        store.Save(150, 150, new Dictionary<string, double> { ["rainratein"] = .2 });
        List<ChartReading> points = store.ChartHistory(100, 145, 20, ["dewptf", "rainratein"]);

        Assert.Equal([119, 120], points.Select(point => point.Time));
        Assert.Equal(2, points[0].Metrics.Count);
        Assert.Equal(.12, points[0].Metrics["rainratein"]);
        Assert.True(points[0].RainRateEstimated);
        Assert.Single(points[1].Metrics);
        Assert.False(points[1].RainRateEstimated);
        Assert.DoesNotContain("tempf", points[0].Metrics);
    }

    [Fact]
    public void PersistsUpdatesAndClearsCustomSensorNames()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        store.SetSensorName("channel-1", "Old name");
        store.SetSensorName("channel-1", "Bedroom");

        WeatherStore reopened = new(database.Path);
        Assert.Equal("Bedroom", reopened.SensorNames()["channel-1"]);
        reopened.SetSensorName("channel-1", "");
        Assert.Empty(reopened.SensorNames());
    }

    [Fact]
    public void ReportsYesterdayAcrossNewYearWithoutIncludingItInYearToDate()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        long yesterday = DateTimeOffset.Parse("2022-12-31T12:00:00Z", CultureInfo.InvariantCulture).ToUnixTimeSeconds();
        long today = DateTimeOffset.Parse("2023-01-01T12:00:00Z", CultureInfo.InvariantCulture).ToUnixTimeSeconds();
        store.Save(yesterday, yesterday, new Dictionary<string, double> { ["tempf"] = 20, ["dailyrainin"] = 2 });
        store.Save(today, today, new Dictionary<string, double> { ["tempf"] = 40, ["dailyrainin"] = 1 });

        DateTimeOffset now = DateTimeOffset.FromUnixTimeSeconds(today);
        WeatherOverview overview = store.Overview(now, TimeZoneInfo.Utc);
        Assert.Equivalent(new TemperatureRange(20, 20, new DateOnly(2022, 12, 31), new DateOnly(2022, 12, 31)), overview.Temperatures["tempf"]["yesterday"]);
        Assert.Equivalent(new TemperatureRange(40, 40, new DateOnly(2023, 1, 1), new DateOnly(2023, 1, 1)), overview.Temperatures["tempf"]["year"]);
        Assert.Equivalent(new RainfallTotals(1, 1, 1), overview.Rainfall);
        Assert.Same(overview, store.Overview(now.AddSeconds(1), TimeZoneInfo.Utc));
    }

    [Fact]
    public void SurfacesSqliteOpenFailureForAnInvalidDatabasePath()
    {
        using TemporaryDatabase database = new();
        Directory.CreateDirectory(database.Path);

        Assert.Throws<Microsoft.Data.Sqlite.SqliteException>(() => new WeatherStore(database.Path));
    }
	
    [Fact]
    public void OverviewUsesLocalCalendarAndPreservesRainWhenCounterResets()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        TimeZoneInfo zone = TimeZoneInfo.FindSystemTimeZoneById("America/Los_Angeles");
        Save("2026-10-31T15:00:00Z", 86, 2);
        Save("2026-11-01T15:00:00Z", 49, 1.5);
        Save("2026-11-15T15:00:00Z", 70, .3);
        Save("2026-11-19T07:50:00Z", 42);
        Save("2026-11-19T08:10:00Z", 46, .4);
        Save("2026-11-19T09:00:00Z", 50, .395);
        Save("2026-11-19T10:00:00Z", 51, 0);
        Save("2026-11-19T11:00:00Z", 62, .25);
        Save("2026-11-19T13:00:00Z", 99, 7);

        WeatherOverview overview = store.Overview(DateTimeOffset.Parse("2026-11-19T12:00:00Z", CultureInfo.InvariantCulture), zone);
        Dictionary<string, TemperatureRange> outdoor = overview.Temperatures["tempf"];
        Assert.Equivalent(new TemperatureRange(46, 62, new DateOnly(2026, 11, 19), new DateOnly(2026, 11, 19)), outdoor["today"]);
        Assert.Equivalent(new TemperatureRange(42, 42, new DateOnly(2026, 11, 18), new DateOnly(2026, 11, 18)), outdoor["yesterday"]);
        Assert.Equivalent(new TemperatureRange(42, 70, new DateOnly(2026, 11, 18), new DateOnly(2026, 11, 15)), outdoor["week"]);
        Assert.Equivalent(new TemperatureRange(42, 70, new DateOnly(2026, 11, 18), new DateOnly(2026, 11, 15)), outdoor["month"]);
        Assert.Equivalent(new TemperatureRange(42, 86, new DateOnly(2026, 11, 18), new DateOnly(2026, 10, 31)), outdoor["year"]);
        Assert.Equivalent(new TemperatureRange(43, 87, new DateOnly(2026, 11, 18), new DateOnly(2026, 10, 31)), overview.Temperatures["temp1f"]["year"]);
        Assert.Equal(.95, overview.Rainfall.Week!.Value, 3);
        Assert.Equal(2.45, overview.Rainfall.Month!.Value, 3);
        Assert.Equal(4.45, overview.Rainfall.Year!.Value, 3);

        void Save(string timestamp, double temperature, double? rain = null)
        {
            long stamp = DateTimeOffset.Parse(timestamp, CultureInfo.InvariantCulture).ToUnixTimeSeconds();
            Dictionary<string, double> metrics = new() { ["tempf"] = temperature, ["temp1f"] = temperature + 1 };
            if (rain.HasValue)
            {
                metrics.Add("dailyrainin", rain.Value);
            }
            store.Save(stamp, stamp, metrics);
        }
    }

    [Fact]
    public void CatalogIncludesPriorYearSensorsWithoutCountingTheirRainOrTemperature()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        long old = DateTimeOffset.Parse("2025-12-01T12:00:00Z", CultureInfo.InvariantCulture).ToUnixTimeSeconds();
        long current = DateTimeOffset.Parse("2026-06-01T12:00:00Z", CultureInfo.InvariantCulture).ToUnixTimeSeconds();
        store.Save(old, old, new Dictionary<string, double> { ["temp2f"] = 90, ["dailyrainin"] = 10 });
        store.Save(current, current, new Dictionary<string, double> { ["tempf"] = 60, ["dailyrainin"] = 1 });

        WeatherOverview result = store.Overview(DateTimeOffset.FromUnixTimeSeconds(current), TimeZoneInfo.Utc);

        Assert.Contains("temp2f", result.MetricKeys);
        Assert.False(result.Temperatures.ContainsKey("temp2f"));
        Assert.Equal(1, result.Rainfall.Year);
    }
    
    [Fact]
    public void FirstWeekOfYearIncludesDaysFromPreviousDecember()
    {
        using TemporaryDatabase database = new();
        WeatherStore store = new(database.Path);
        long stamp = DateTimeOffset.Parse("2025-12-31T12:00:00Z", CultureInfo.InvariantCulture).ToUnixTimeSeconds();
        store.Save(stamp, stamp, new Dictionary<string, double> { ["tempf"] = 40 });
        WeatherOverview result = store.Overview(DateTimeOffset.Parse("2026-01-01T12:00:00Z", CultureInfo.InvariantCulture), TimeZoneInfo.Utc);
        Assert.Equal(40, result.Temperatures["tempf"]["week"].Low);
        Assert.False(result.Temperatures["tempf"].ContainsKey("year"));
    }
}