using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using MJCS.StationView.Models.Readings;
using MJCS.StationView.Models.Station;
using MJCS.StationView.Models.Summaries;
using MJCS.StationView.Models.History;
using MJCS.StationView.Models.Weather;
using System.Text.Json;

namespace MJCS.StationView.Persistence;

/// <summary>Persists raw station readings and sensor names in SQLite and serves dashboard summaries.</summary>
public sealed class WeatherStore
{
    private readonly ILogger<WeatherStore> logger;
    private readonly string connectionString;
    private readonly Lock overviewLock = new();
    private DateOnly cachedOverviewDate;
    private DateTimeOffset refreshOverviewAfter;
    private WeatherOverview? cachedOverview;

    /// <summary>Initializes the SQLite database and ensures the required tables and index exist.</summary>
    /// <param name="path">The absolute database file path.</param>
    /// <param name="logger">The application logger, or a silent logger for standalone use.</param>
    public WeatherStore(string path, ILogger<WeatherStore>? logger = null)
    {
        this.logger = logger ?? NullLogger<WeatherStore>.Instance;
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        connectionString = new SqliteConnectionStringBuilder { DataSource = path, DefaultTimeout = 5 }.ToString();

        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();

        // WAL allows dashboard readers to proceed while station uploads commit.
        // sample_time places observed and receipt-only readings on the same indexed timeline.
        command.CommandText = """
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS readings (
                id INTEGER PRIMARY KEY,
                observed INTEGER UNIQUE,
                received INTEGER NOT NULL,
                sample_time INTEGER GENERATED ALWAYS AS (coalesce(observed, received)) STORED,
                metrics TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS readings_sample_time ON readings(sample_time);
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sensor_names (
                sensor TEXT PRIMARY KEY,
                name TEXT NOT NULL
            );
            """;
        command.ExecuteNonQuery();
    }

    /// <summary>Stores an upload and merges measurements for an existing observation timestamp.</summary>
    /// <param name="observed">The station's observation time in Unix seconds, if valid.</param>
    /// <param name="received">The server's receipt time in Unix seconds.</param>
    /// <param name="metrics">The raw measurements to persist.</param>
    public void Save(long? observed, long received, Dictionary<string, double> metrics)
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();

        command.CommandText = """
            INSERT INTO readings (observed, received, metrics) VALUES ($observed, $received, $metrics)
            ON CONFLICT (observed) DO UPDATE SET received = max(readings.received, excluded.received),
                metrics = json_patch(readings.metrics, excluded.metrics);
            """;
        // A repeated observation merges its supplied fields atomically and retains the latest receipt time.
        command.Parameters.AddWithValue("$observed", (object?)observed ?? DBNull.Value);
        command.Parameters.AddWithValue("$received", received);
        command.Parameters.AddWithValue("$metrics", JsonSerializer.Serialize(metrics));
        command.ExecuteNonQuery();
        logger.LogInformation("Stored station reading with {MetricCount} metrics, observed {Observed}, received {Received}",
            metrics.Count, observed, received);
    }

    /// <summary>Returns the station model shared by all dashboard clients.</summary>
    /// <returns>The saved model, or the original WS-2902 default.</returns>
    public string StationModel()
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "SELECT value FROM settings WHERE key = 'station-model'";
        return command.ExecuteScalar() as string ?? "WS-2902";
    }

    /// <summary>Persists the station model without changing measurement data.</summary>
    /// <param name="model">The validated display model.</param>
    public void SetStationModel(string model)
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "INSERT INTO settings (key, value) VALUES ('station-model', $model) ON CONFLICT(key) DO UPDATE SET value = excluded.value";
        command.Parameters.AddWithValue("$model", model);
        command.ExecuteNonQuery();
    }
    /// <summary>Reads the optional station coordinates saved by the configuration modal.</summary>
    /// <returns>The shared location, or null when no location has been configured.</returns>
    public StationLocation? Location()
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "SELECT value FROM settings WHERE key = 'station-location'";
        string? value = command.ExecuteScalar() as string;
        return value is null ? null : JsonSerializer.Deserialize<StationLocation>(value);
    }

    /// <summary>Saves or clears the optional station coordinates without changing measurements.</summary>
    /// <param name="location">The validated coordinates, or null to clear them.</param>
    public void SetLocation(StationLocation? location)
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = location is null
            ? "DELETE FROM settings WHERE key = 'station-location'"
            : "INSERT INTO settings(key,value) VALUES('station-location',$value) ON CONFLICT(key) DO UPDATE SET value=excluded.value";
        command.Parameters.AddWithValue("$value", JsonSerializer.Serialize(location));
        command.ExecuteNonQuery();
        logger.LogInformation("Updated station location; cleared {Cleared}", location is null);
    }

    /// <summary>Reads the last successful forecast for a coordinate pair without touching station observations.</summary>
    public string? ReadForecastCache(string location)
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "SELECT value FROM settings WHERE key = $key";
        command.Parameters.AddWithValue("$key", "forecast:" + location);
        return command.ExecuteScalar() as string;
    }

    /// <summary>Atomically replaces the location-specific forecast only after a successful provider response.</summary>
    public void SaveForecastCache(string location, string json)
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "INSERT INTO settings(key,value) VALUES($key,$value) ON CONFLICT(key) DO UPDATE SET value=excluded.value";
        command.Parameters.AddWithValue("$key", "forecast:" + location);
        command.Parameters.AddWithValue("$value", json);
        command.ExecuteNonQuery();
    }

    /// <summary>Returns the latest sample by observation time, with receipt time used as a fallback.</summary>
    public Reading? Latest() =>
        Read("SELECT sample_time, received, metrics FROM readings ORDER BY sample_time DESC, id DESC LIMIT 1", 0)
            .FirstOrDefault();

    /// <summary>Returns chronological samples, optionally keeping only the latest sample in each time bucket.</summary>
    /// <param name="start">The inclusive lower bound in Unix seconds.</param>
    /// <param name="bucketSeconds">The width of each bucket, or zero for full-resolution history.</param>
    public List<Reading> History(long start, int bucketSeconds) =>
        Read(HistoryRowsSql(bucketSeconds), start, bucketSeconds);

    /// <summary>Reads the requested chart series and the inputs needed to derive missing values.</summary>
    /// <param name="start">The inclusive lower bound in Unix seconds.</param>
    /// <param name="end">The inclusive upper bound in Unix seconds.</param>
    /// <param name="bucketSeconds">The bucket size, or zero for full-resolution readings.</param>
    /// <param name="requested">The validated measurement keys to include in the response.</param>
    public List<ChartReading> ChartHistory(long start, long end, int bucketSeconds, IReadOnlyCollection<string> requested)
    {
        // Include source measurements needed for calculated fields, then trim the response to the requested series.
        string[] fields = requested.Concat(requested.SelectMany(DerivedWeather.Dependencies)).Distinct().ToArray();
        string projection = string.Join(", ", fields.Select((_, index) => $"json_extract(metrics, $metric{index})"));

        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        // Bind JSON paths as values and project only the requested fields and their calculation inputs.
        command.CommandText = bucketSeconds == 0
            ? $"SELECT sample_time, {projection} FROM readings WHERE sample_time BETWEEN $start AND $end ORDER BY sample_time, id"
            // Seek to the newest indexed timestamp in each bucket before reading the measurement JSON.
            : $"""
                WITH RECURSIVE buckets(bucket_start) AS (
                    SELECT $start
                    UNION ALL
                    SELECT bucket_start + $bucketSeconds FROM buckets WHERE bucket_start + $bucketSeconds <= $end
                )
                SELECT sample_time, {projection}
                FROM readings
                WHERE id IN (
                    SELECT (
                        SELECT id FROM readings
                        WHERE sample_time >= bucket_start
                          AND sample_time < bucket_start + $bucketSeconds
                          AND sample_time <= $end
                        ORDER BY sample_time DESC, id DESC
                        LIMIT 1
                    )
                    FROM buckets
                )
                ORDER BY sample_time, id
                """;
        SetHistoryParameters(command, start, bucketSeconds);
        command.Parameters.AddWithValue("$end", end);
        for (int index = 0; index < fields.Length; index++)
        {
            command.Parameters.AddWithValue($"$metric{index}", "$." + fields[index]);
        }

        using SqliteDataReader reader = command.ExecuteReader();
        List<ChartReading> readings = [];
        while (reader.Read())
        {
            Dictionary<string, double> inputs = [];
            for (int index = 0; index < fields.Length; index++)
            {
                // SQLite returns integral JSON numbers as Int64 and fractional values as Double.
                object value = reader.GetValue(index + 1);
                if (value is long integer)
                {
                    inputs.Add(fields[index], integer);
                }
                else if (value is double real && double.IsFinite(real))
                {
                    inputs.Add(fields[index], real);
                }
            }

            bool estimated = DerivedWeather.AddMissingValues(inputs);
            Dictionary<string, double> metrics = [];
            foreach (string key in requested)
            {
                if (inputs.TryGetValue(key, out double value))
                {
                    metrics.Add(key, value);
                }
            }
            if (metrics.Count > 0)
            {
                readings.Add(new ChartReading(reader.GetInt64(0), metrics, estimated && metrics.ContainsKey("rainratein")));
            }
        }

        return readings;
    }

    /// <summary>Shares the full-resolution and sampled range queries between history readers.</summary>
    private static string HistoryRowsSql(int bucketSeconds) =>
        bucketSeconds == 0
            ? "SELECT sample_time, received, metrics, id FROM readings WHERE sample_time >= $start ORDER BY sample_time, id"
            : """
                SELECT max(sample_time) AS sample_time, received, metrics, id
                FROM readings
                WHERE sample_time >= $start
                GROUP BY (sample_time - $start) / $bucketSeconds
                ORDER BY max(sample_time)
                """;

    /// <summary>Binds the lookback start and bucket width used by the history queries.</summary>
    private static void SetHistoryParameters(SqliteCommand command, long start, int bucketSeconds)
    {
        command.Parameters.AddWithValue("$start", start);
        if (bucketSeconds > 0)
        {
            command.Parameters.AddWithValue("$bucketSeconds", bucketSeconds);
        }
    }
	
    /// <summary>Materializes a reading query and derives missing values for the dashboard response.</summary>
    private List<Reading> Read(string sql, long start, int bucketSeconds = 0, long? end = null)
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = sql;
        SetHistoryParameters(command, start, bucketSeconds);
        if (end.HasValue)
        {
            command.Parameters.AddWithValue("$end", end.Value);
        }

        using SqliteDataReader reader = command.ExecuteReader();
        List<Reading> readings = [];
        while (reader.Read())
        {
            Dictionary<string, double> metrics = JsonSerializer.Deserialize<Dictionary<string, double>>(reader.GetString(2))!;
            // Enrich the response copy so the database retains the original station measurements.
            bool rainRateEstimated = DerivedWeather.AddMissingValues(metrics);
            readings.Add(new Reading(reader.GetInt64(0), reader.GetInt64(1), metrics, rainRateEstimated));
        }
        return readings;
    }

    /// <summary>Lists only station-local calendar dates that contain database readings.</summary>
    /// <param name="timeZone">The configured station time zone.</param>
    /// <returns>Available dates in chronological order, including dates older than one year.</returns>
    public List<DateOnly> AvailableDates(TimeZoneInfo timeZone)
    {
        List<DateOnly> dates = [];
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "SELECT MIN(sample_time) FROM readings WHERE sample_time >= $start";
        SqliteParameter start = command.Parameters.AddWithValue("$start", long.MinValue);
        while (command.ExecuteScalar() is long stamp)
        {
            DateOnly date = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(
                DateTimeOffset.FromUnixTimeSeconds(stamp), timeZone).DateTime);
            dates.Add(date);
            // Seek the next local midnight through the index instead of scanning all samples.
            start.Value = LocalMidnight(date.AddDays(1), timeZone);
        }
        return dates;
    }

    /// <summary>Counts saved readings and distinct reporting days across the entire archive.</summary>
    /// <param name="timeZone">The station time zone used to group calendar dates.</param>
    public ArchiveStatistics ArchiveStatistics(TimeZoneInfo timeZone)
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        // Count rows through SQLite and seek indexed day boundaries; never deserialize metrics for header totals.
        command.CommandText = "SELECT COUNT(*) FROM readings";
        long entries = (long)command.ExecuteScalar()!;
        return new ArchiveStatistics(AvailableDates(timeZone).Count, entries);
    }
    
    /// <summary>Streams full-resolution data into overall and daily grid summaries.</summary>
    /// <param name="start">The first selected local date.</param>
    /// <param name="end">The last selected local date, included in the result.</param>
    /// <param name="timeZone">The configured station time zone.</param>
    /// <returns>Per-reading averages and timed extremes for all measurements.</returns>
    public GridReport GridReport(DateOnly start, DateOnly end, TimeZoneInfo timeZone)
    {
        GridStatisticsBuilder summary = new();
        Dictionary<DateOnly, GridStatisticsBuilder> days = [];
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "SELECT sample_time, metrics FROM readings WHERE sample_time >= $start AND sample_time < $end ORDER BY sample_time, id";
        command.Parameters.AddWithValue("$start", LocalMidnight(start, timeZone));
        command.Parameters.AddWithValue("$end", LocalMidnight(end.AddDays(1), timeZone));
        using SqliteDataReader reader = command.ExecuteReader();
        while (reader.Read())
        {
            long time = reader.GetInt64(0);
            DateOnly date = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(
                DateTimeOffset.FromUnixTimeSeconds(time), timeZone).DateTime);
            Dictionary<string, double> metrics = JsonSerializer.Deserialize<Dictionary<string, double>>(reader.GetString(1))!;
            DerivedWeather.AddMissingValues(metrics);
            summary.Add(time, metrics);
            if (!days.TryGetValue(date, out GridStatisticsBuilder? day))
            {
                day = new GridStatisticsBuilder();
                days.Add(date, day);
            }
            day.Add(time, metrics);
        }
        return new GridReport(summary.Build(), days.Select(pair => new GridDay(pair.Key, pair.Value.Build())).ToList());
    }

    /// <summary>Returns every full-resolution sample for a selected local date.</summary>
    /// <param name="date">The local calendar date.</param>
    /// <param name="timeZone">The configured station time zone.</param>
    /// <returns>Chronological reported and derived readings.</returns>
    public List<Reading> GridDayReadings(DateOnly date, TimeZoneInfo timeZone) =>
        Read("SELECT sample_time, received, metrics FROM readings WHERE sample_time >= $start AND sample_time < $end ORDER BY sample_time, id",
            LocalMidnight(date, timeZone), end: LocalMidnight(date.AddDays(1), timeZone));

    /// <summary>Converts a station-local calendar midnight to Unix seconds.</summary>
    /// <param name="date">The local calendar date.</param>
    /// <param name="timeZone">The configured station time zone.</param>
    /// <returns>The UTC boundary for the requested date.</returns>
    private static long LocalMidnight(DateOnly date, TimeZoneInfo timeZone) =>
        new DateTimeOffset(TimeZoneInfo.ConvertTimeToUtc(date.ToDateTime(TimeOnly.MinValue), timeZone)).ToUnixTimeSeconds();
    
    /// <summary>Calculates calendar rainfall and temperature extremes from full-resolution readings.</summary>
    /// <param name="now">The reporting cutoff.</param>
    /// <param name="timeZone">The console's time zone used to determine local calendar periods.</param>
    /// <returns>The rainfall totals and temperature ranges, cached briefly for dashboard polling.</returns>
    public WeatherOverview Overview(DateTimeOffset now, TimeZoneInfo timeZone)
    {
        DateOnly today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(now, timeZone).DateTime);
        // Share one summary calculation across concurrent polls and refresh it when its local-day scope changes.
        lock (overviewLock)
        {
            if (cachedOverview is not null && today == cachedOverviewDate && now < refreshOverviewAfter)
            {
                return cachedOverview;
            }

            // Calendar periods begin at local midnight, and the reporting week begins on Sunday.
            DateOnly weekStart = today.AddDays(-(int)today.DayOfWeek);
            DateOnly monthStart = new DateOnly(today.Year, today.Month, 1);
            DateOnly yearStart = new DateOnly(today.Year, 1, 1);
            // Include yesterday even when the new year begins on the first day of the reporting week.
            DateOnly yesterday = today.AddDays(-1);
            DateOnly start = weekStart < yearStart ? weekStart : yearStart;
            if (yesterday < start)
            {
                start = yesterday;
            }

            DateTime startUtc = TimeZoneInfo.ConvertTimeToUtc(start.ToDateTime(TimeOnly.MinValue), timeZone);
            long calendarStart = new DateTimeOffset(startUtc).ToUnixTimeSeconds();
            // The measurement catalog covers a rolling year, which can extend beyond the calendar summary window.
            long catalogStart = now.AddDays(-365).ToUnixTimeSeconds();

            using SqliteConnection connection = Open();
            using SqliteCommand command = connection.CreateCommand();

            command.CommandText = """
                SELECT sample_time, metrics
                FROM readings
                WHERE sample_time BETWEEN $start AND $end

                ORDER BY sample_time, id
                """;
            command.Parameters.AddWithValue("$start", Math.Min(calendarStart, catalogStart));
            command.Parameters.AddWithValue("$end", now.ToUnixTimeSeconds());

            // highWater tracks rainfall already counted in the current local day or post-reset segment.
            DateOnly? day = null;
            double highWater = 0;
            double week = 0, month = 0, year = 0;
            bool hasWeek = false, hasMonth = false, hasYear = false;
            Dictionary<DateOnly, Dictionary<string, TemperatureRange>> dailyTemperatures = [];
            HashSet<string> metricKeys = [];
            using SqliteDataReader reader = command.ExecuteReader();
            while (reader.Read())
            {
                long stamp = reader.GetInt64(0);
                using JsonDocument metrics = JsonDocument.Parse(reader.GetString(1));
                bool inCatalog = stamp >= catalogStart;
                bool inCalendar = stamp >= calendarStart;
                DateOnly localDay = default;
                Dictionary<string, TemperatureRange>? dailyRanges = null;
                // Reuse daily extrema across today, yesterday, week, month, and year summaries.
                if (inCalendar)
                {
                    DateTimeOffset measured = DateTimeOffset.FromUnixTimeSeconds(stamp);
                    localDay = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(measured, timeZone).DateTime);
                    if (!dailyTemperatures.TryGetValue(localDay, out dailyRanges))
                    {
                        dailyRanges = [];
                        dailyTemperatures.Add(localDay, dailyRanges);
                    }
                }

                // Use one pass over the sample for the measurement catalog and the day's extrema.
                foreach (JsonProperty field in metrics.RootElement.EnumerateObject())
                {
                    string key = field.Name;
                    if (inCatalog)
                    {
                        metricKeys.Add(key);
                    }
                    if (dailyRanges is not null && key.StartsWith("temp", StringComparison.Ordinal) && Sensors.Accepts(key)
                        && field.Value.ValueKind == JsonValueKind.Number
                        && field.Value.TryGetDouble(out double temperature) && double.IsFinite(temperature))
                    {
                        ExtendRange(dailyRanges, key, new TemperatureRange(temperature, temperature, localDay, localDay));
                    }
                }

                // Older catalog-only samples contribute available sensor keys before leaving the calendar calculations.
                if (!inCalendar)
                {
                    continue;
                }

                if (!metrics.RootElement.TryGetProperty("dailyrainin", out JsonElement rain)
                    || rain.ValueKind != JsonValueKind.Number || !rain.TryGetDouble(out double value)
                    || !double.IsFinite(value) || value < 0)
                {
                    continue;
                }
                // A new local day starts a new counter. A substantial drop within the day
                // starts a new counter segment while preserving rain already recorded.
                // The cloud export rounds to hundredths, so ignore smaller reversals.
                if (localDay != day || value == 0 || highWater - value > 0.01)
                {
                    highWater = 0;
                }

                // Count each increase once across repeated uploads and small rounding reversals.
                double increment = Math.Max(0, value - highWater);
                highWater = Math.Max(highWater, value);
                day = localDay;
                // A single rainfall increment can belong to the week, month, and year simultaneously.
                if (localDay >= weekStart)
                {
                    week += increment;
                    hasWeek = true;
                }
                if (localDay >= monthStart)
                {
                    month += increment;
                    hasMonth = true;
                }
                if (localDay >= yearStart)
                {
                    year += increment;
                    hasYear = true;
                }
            }

            // Combine daily bounds into calendar periods without sampling the original readings.
            Dictionary<string, Dictionary<string, TemperatureRange>> temperatures = [];
            foreach (KeyValuePair<DateOnly, Dictionary<string, TemperatureRange>> dailyReading in dailyTemperatures)
            {
                DateOnly date = dailyReading.Key;
                Dictionary<string, TemperatureRange> readings = dailyReading.Value;
                foreach (KeyValuePair<string, TemperatureRange> reading in readings)
                {
                    string key = reading.Key;
                    TemperatureRange span = reading.Value;
                    if (!temperatures.TryGetValue(key, out Dictionary<string, TemperatureRange>? periods))
                    {
                        periods = [];
                        temperatures.Add(key, periods);
                    }
                    if (date == today)
                    {
                        ExtendRange(periods, "today", span);
                    }

                    if (date == yesterday)
                    {
                        ExtendRange(periods, "yesterday", span);
                    }

                    if (date >= weekStart)
                    {
                        ExtendRange(periods, "week", span);
                    }

                    if (date >= monthStart)
                    {
                        ExtendRange(periods, "month", span);
                    }

                    if (date >= yearStart)
                    {
                        ExtendRange(periods, "year", span);
                    }
                }
            }

            // Preserve the difference between a measured zero and a period with no usable rainfall readings.
            RainfallTotals rainfall = new RainfallTotals(hasWeek ? week : null, hasMonth ? month : null, hasYear ? year : null);
            cachedOverview = new WeatherOverview(rainfall, temperatures, metricKeys);
            cachedOverviewDate = today;
            // Limit full-resolution rescans during polling while bounding the age of displayed summaries.
            refreshOverviewAfter = now.AddSeconds(30);
            logger.LogDebug("Rebuilt weather overview with {MetricCount} metrics through {Cutoff}", metricKeys.Count, now);
            return cachedOverview;
        }
    }

	/// <summary>Merges a sample or daily span into the extrema accumulated for a key.</summary>
    private static void ExtendRange(Dictionary<string, TemperatureRange> ranges, string key, TemperatureRange sample)
    {
        if (ranges.TryGetValue(key, out TemperatureRange? existing))
        {
            // Strict comparisons retain the earlier occurrence date when multiple samples share an extreme.
            ranges[key] = new TemperatureRange(
                Math.Min(existing.Low, sample.Low),
                Math.Max(existing.High, sample.High),
                sample.Low < existing.Low ? sample.LowDate : existing.LowDate,
                sample.High > existing.High ? sample.HighDate : existing.HighDate);
        }
        else
        {
            ranges.Add(key, sample);
        }
    }

	/// <summary>Returns the stored sensor name overrides keyed by sensor identifier.</summary>
    public Dictionary<string, string> SensorNames()
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "SELECT sensor, name FROM sensor_names";
        using SqliteDataReader reader = command.ExecuteReader();
        Dictionary<string, string> names = [];
        while (reader.Read())
        {
            names.Add(reader.GetString(0), reader.GetString(1));
        }

        return names;
    }

    /// <summary>Stores a custom name, or removes the override when the name is empty.</summary>
    /// <param name="sensor">The validated sensor identifier.</param>
    /// <param name="name">The trimmed display name.</param>
    public void SetSensorName(string sensor, string name)
    {
        using SqliteConnection connection = Open();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = name.Length == 0
            ? "DELETE FROM sensor_names WHERE sensor = $sensor"
            : """
              INSERT INTO sensor_names (sensor, name) VALUES ($sensor, $name)
              ON CONFLICT (sensor) DO UPDATE SET name = excluded.name;
              """;
        command.Parameters.AddWithValue("$sensor", sensor);
        if (name.Length > 0)
        {
            command.Parameters.AddWithValue("$name", name);
        }

        command.ExecuteNonQuery();
    }

    /// <summary>Opens a SQLite connection for the caller to dispose.</summary>
    private SqliteConnection Open()
    {
        SqliteConnection connection = new SqliteConnection(connectionString);
        try
        {
            connection.Open();
            return connection;
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "Failed to open the weather database");
            connection.Dispose();
            throw;
        }
    }
}