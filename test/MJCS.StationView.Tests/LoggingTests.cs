using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using MJCS.StationView.Web.Logging;
using NLog;
using NLog.Config;
using NLog.Extensions.Logging;
using NLog.Targets;
using System.Text.Json;
using MJCS.StationView.Web;

namespace MJCS.StationView.Tests;

public sealed class LoggingTests
{
    [Fact]
    public void JsonLogsPreservePropertiesAndExceptionsAndExpireOnlyOldLogFiles()
    {
        using TemporaryDatabase database = new();
        string directory = Path.Combine(Path.GetDirectoryName(database.Path)!, "custom-logs");
        Directory.CreateDirectory(directory);
        string expired = Path.Combine(directory, "stationview-20000101.jsonl");
        string recent = Path.Combine(directory, $"stationview-{DateTime.Now.AddDays(-1):yyyyMMdd}.jsonl");
        string invalidDate = Path.Combine(directory, "stationview-invalid.jsonl");
        string expiredRoll = Path.Combine(directory, "stationview-20000101_01.jsonl");
        File.WriteAllText(invalidDate, "keep");
        File.WriteAllText(expiredRoll, "expired");
        string unrelated = Path.Combine(directory, "keep.txt");
        File.WriteAllText(expired, "expired");
        File.WriteAllText(recent, "recent");
        File.WriteAllText(unrelated, "unrelated");
        IConfiguration configuration = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["Logging:Directory"] = directory }).Build();
        WeatherSettings settings = WeatherSettings.Load(configuration, Path.GetDirectoryName(database.Path)!);
        using (LogFactory logFactory = LocalLogging.Configure(configuration, settings))
        {
            Logger logger = logFactory.GetLogger("Test");
            logger.Info("Stored {MetricCount} readings", 3);
            logger.Error(new InvalidOperationException("test failure"), "Failed operation {Operation}", "test");
        }
        Assert.False(File.Exists(expired));
        Assert.True(File.Exists(recent));
        Assert.True(File.Exists(unrelated));
        Assert.True(File.Exists(invalidDate));
        Assert.False(File.Exists(expiredRoll));
        string current = Directory.GetFiles(directory, "stationview-*.jsonl").Single(path => path != recent && path != invalidDate);
        string[] lines = File.ReadAllLines(current);
        Assert.Equal(2, lines.Length);
        using JsonDocument stored = JsonDocument.Parse(lines[0]);
        Assert.Equal(3, stored.RootElement.GetProperty("MetricCount").GetInt32());
        Assert.Equal("StationView", stored.RootElement.GetProperty("Application").GetString());
        using JsonDocument failure = JsonDocument.Parse(lines[1]);
        Assert.Contains("test failure", failure.RootElement.GetProperty("@x").GetString());
    }

    [Theory]
    [InlineData(200, 0, Microsoft.Extensions.Logging.LogLevel.Debug)]
    [InlineData(400, 0, Microsoft.Extensions.Logging.LogLevel.Warning)]
    [InlineData(500, 0, Microsoft.Extensions.Logging.LogLevel.Error)]
    [InlineData(200, 1050, Microsoft.Extensions.Logging.LogLevel.Warning)]
    public async Task RequestLogsUseSafeRouteTemplatesAndStructuredTiming(int status, int delay, Microsoft.Extensions.Logging.LogLevel level)
    {
        TestSink sink = new();
        using LogFactory logFactory = CreateTestFactory(sink);
        using ILoggerFactory factory = LoggerFactory.Create(logging => logging.AddNLog(_ => logFactory));
        DefaultHttpContext context = new();
        context.Request.Path = "/data/report/passkey=SECRET";
        context.Request.QueryString = new QueryString("?token=SECRET");
        context.Request.Method = "POST";
        context.SetEndpoint(new RouteEndpoint(_ => Task.CompletedTask, RoutePatternFactory.Parse("/data/report/{**suffix}"),
            0, EndpointMetadataCollection.Empty, "Upload"));
        RequestLoggingMiddleware middleware = new(async ctx =>
        {
            await Task.Delay(delay, TestContext.Current.CancellationToken);
            ctx.Response.StatusCode = status;
        }, factory.CreateLogger<RequestLoggingMiddleware>());
        await middleware.InvokeAsync(context);
        LogEventInfo entry = Assert.Single(sink.Events);
        Assert.Equal((int)level, entry.Level.Ordinal);
        Assert.Equal(status, entry.Properties["StatusCode"]);
        Assert.Equal("/data/report/{**suffix}", entry.Properties["Route"]);
        Assert.DoesNotContain("SECRET", entry.FormattedMessage);
        Assert.True(entry.Properties.ContainsKey("ElapsedMilliseconds"));
        Assert.False(string.IsNullOrEmpty(sink.RequestId));
    }

    [Fact]
    public async Task RequestFailuresAreLoggedAndRethrownIncludingClientCancellation()
    {
        TestSink sink = new();
        using LogFactory logFactory = CreateTestFactory(sink);
        using ILoggerFactory factory = LoggerFactory.Create(logging => logging.AddNLog(_ => logFactory));
        DefaultHttpContext context = new();
        InvalidOperationException failure = new("database unavailable");
        RequestLoggingMiddleware failed = new(_ => throw failure, factory.CreateLogger<RequestLoggingMiddleware>());
        Assert.Same(failure, await Assert.ThrowsAsync<InvalidOperationException>(() => failed.InvokeAsync(context)));
        Assert.Same(failure, sink.Events[^1].Exception);
        Assert.Equal(NLog.LogLevel.Error, sink.Events[^1].Level);

        RequestLoggingMiddleware canceled = new(_ => throw new OperationCanceledException(), factory.CreateLogger<RequestLoggingMiddleware>());
        // An unsolicited cancellation remains a failure unless the request's token is canceled.
        await Assert.ThrowsAsync<OperationCanceledException>(() => canceled.InvokeAsync(context));
        Assert.Equal(NLog.LogLevel.Error, sink.Events[^1].Level);
        context.RequestAborted = new CancellationToken(true);
        await Assert.ThrowsAsync<OperationCanceledException>(() => canceled.InvokeAsync(context));
        Assert.Equal(NLog.LogLevel.Debug, sink.Events[^1].Level);
    }

    [Fact]
    public async Task UploadLogsContainCountsAndWarningsButNeverProtocolCredentials()
    {
        using TemporaryDatabase database = new();
        using Microsoft.AspNetCore.Mvc.Testing.WebApplicationFactory<WeatherSettings> application =
            new Microsoft.AspNetCore.Mvc.Testing.WebApplicationFactory<WeatherSettings>().WithWebHostBuilder(builder =>
                builder.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(
                    new Dictionary<string, string?> { ["Weather:Database"] = database.Path })));
        using HttpClient client = application.CreateClient();
        string time = Uri.EscapeDataString(DateTimeOffset.UtcNow.ToString("yyyy-MM-dd HH:mm:ss"));
        string upload = await client.GetStringAsync(
            $"/data/report/passkey=SECRET&dateutc={time}&tempf=65&lightning_time=123&lightning_day=2&lightning_distance=3?token=SECRET",
            TestContext.Current.CancellationToken);
        Assert.Equal("success", upload);
        await application.DisposeAsync();
        string logs = string.Join(Environment.NewLine, Directory.GetFiles(Path.Combine(Path.GetDirectoryName(database.Path)!, "logs"))
            .Select(File.ReadAllText));
        Assert.Contains("Stored station reading", logs);
        Assert.Contains("\"MetricCount\":4", logs);
        Assert.DoesNotContain("SECRET", logs);
    }

    [Fact]
    public void FullLogFileRollsWithoutLosingExistingData()
    {
        using TemporaryDatabase database = new();
        string directory = Path.Combine(Path.GetDirectoryName(database.Path)!, "logs");
        Directory.CreateDirectory(directory);
        string current = Path.Combine(directory, $"stationview-{DateTime.Now:yyyyMMdd}.jsonl");
        using (FileStream stream = File.Create(current))
        {
            stream.SetLength(10 * 1024 * 1024);
        }
        IConfiguration configuration = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["Weather:Database"] = database.Path }).Build();
        WeatherSettings settings = WeatherSettings.Load(configuration, Path.GetDirectoryName(database.Path)!);
        using (LogFactory factory = LocalLogging.Configure(configuration, settings))
        {
            Logger logger = factory.GetLogger("Application");
            logger.Debug("Filtered debug event");
            logger.Info("After size rollover");
        }
        string[] files = Directory.GetFiles(directory, "*.jsonl");
        Assert.Equal(2, files.Length);
        Assert.Single(files, path => new FileInfo(path).Length == 10 * 1024 * 1024);
        string active = files.Single(path => new FileInfo(path).Length < 10 * 1024 * 1024);
        string line = Assert.Single(File.ReadAllLines(active));
        Assert.Contains("After size rollover", line);
        Assert.DoesNotContain("Filtered debug event", line);
    }

    [Fact]
    public void ConfiguredLevelsAndSafeScopesApplyToJsonOutput()
    {
        using TemporaryDatabase database = new();
        string directory = Path.Combine(Path.GetDirectoryName(database.Path)!, "logs");
        IConfiguration configuration = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?>
            {
                ["Weather:Database"] = database.Path,
                ["Logging:LogLevel:Default"] = "Debug",
                ["Logging:LogLevel:Microsoft.AspNetCore"] = "Warning"
            }).Build();
        WeatherSettings settings = WeatherSettings.Load(configuration, Path.GetDirectoryName(database.Path)!);
        using (LogFactory logFactory = LocalLogging.Configure(configuration, settings))
        using (ILoggerFactory factory = LoggerFactory.Create(logging => logging.AddNLog(_ => logFactory)))
        {
            Microsoft.Extensions.Logging.ILogger logger = factory.CreateLogger("Application");
            using IDisposable? scope = logger.BeginScope(new Dictionary<string, object>
            {
                ["RequestPath"] = "SECRET",
                ["QueryString"] = "SECRET",
                ["RequestQueryString"] = "SECRET",
                ["RequestId"] = "correlation-id",
                ["Route"] = "/data/report/{**suffix}"
            });
            logger.LogDebug("Routine {MetricCount} {RequestPath} {QueryString} {RequestQueryString}",
                3, "SECRET", "SECRET", "SECRET");
            Microsoft.Extensions.Logging.ILogger framework = factory.CreateLogger("Microsoft.AspNetCore.Hosting.Diagnostics");
            framework.LogInformation("Filtered framework event");
            framework.LogWarning("Framework warning");
        }
        string[] lines = File.ReadAllLines(Directory.GetFiles(directory, "*.jsonl").Single());
        Assert.Equal(2, lines.Length);
        using JsonDocument entry = JsonDocument.Parse(lines[0]);
        Assert.Equal(3, entry.RootElement.GetProperty("MetricCount").GetInt32());
        Assert.Equal("correlation-id", entry.RootElement.GetProperty("RequestId").GetString());
        Assert.Equal("/data/report/{**suffix}", entry.RootElement.GetProperty("Route").GetString());
        Assert.DoesNotContain("SECRET", string.Join("", lines));
        Assert.Contains("Framework warning", lines[1]);
    }

    private static LogFactory CreateTestFactory(TestSink sink)
    {
        LoggingConfiguration configuration = new();
        configuration.AddRule(NLog.LogLevel.Debug, NLog.LogLevel.Fatal, sink);
        return new LogFactory { Configuration = configuration };
    }

    private sealed class TestSink : Target
    {
        public List<LogEventInfo> Events { get; } = [];
        public string? RequestId { get; private set; }
        protected override void Write(LogEventInfo logEvent)
        {
            ScopeContext.TryGetProperty("RequestId", out object? requestId);
            RequestId = requestId?.ToString();
            Events.Add(logEvent);
        }
    }
}