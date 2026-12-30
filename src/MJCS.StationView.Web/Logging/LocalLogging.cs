using NLog;
using NLog.Config;
using NLog.Layouts;
using NLog.Targets;
using System.Globalization;

namespace MJCS.StationView.Web.Logging;

/// <summary>Configures structured local logs independently of release directories.</summary>
public static class LocalLogging
{
    /// <summary>Creates a host-owned logger with daily JSON files and age-based retention.</summary>
    /// <param name="configuration">Application configuration, including directory and level overrides.</param>
    /// <param name="settings">The resolved database location.</param>
    /// <returns>An isolated logger factory disposed by the host.</returns>
    internal static LogFactory Configure(IConfiguration configuration, WeatherSettings settings)
    {
        string directory = Path.GetFullPath(configuration["Logging:Directory"]
            ?? Path.Combine(Path.GetDirectoryName(settings.DatabasePath)!, "logs"));
        Directory.CreateDirectory(directory);
        // Include pre-migration files in retention; NLog's archive cleanup owns new roll files.
        foreach (string path in Directory.EnumerateFiles(directory, "stationview-*.jsonl"))
        {
            string date = Path.GetFileNameWithoutExtension(path)["stationview-".Length..].Split('_')[0];
            if (DateTime.TryParseExact(date, "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None,
                out DateTime day) && day < DateTime.Today.AddDays(-90))
            {
                File.Delete(path);
            }
        }
        JsonLayout layout = new()
        {
            IncludeEventProperties = true,
            IncludeScopeProperties = true,
            ExcludeProperties = new HashSet<string> { "RequestPath", "QueryString", "RequestQueryString" },
            Attributes =
            {
                new JsonAttribute("@t", "${date:format=o:universalTime=true}"),
                new JsonAttribute("@mt", "${message:raw=true}"),
                new JsonAttribute("@l", "${level}"),
                new JsonAttribute("@x", "${exception:format=tostring}"),
                new JsonAttribute("Application", "StationView")
            }
        };
        FileTarget file = new("localFile")
        {
            FileName = Path.Combine(directory, "stationview-${date:format=yyyyMMdd}.jsonl"),
            Layout = layout,
            ArchiveEvery = FileArchivePeriod.Day,
            ArchiveAboveSize = 10 * 1024 * 1024,
            ArchiveSuffixFormat = "_{0:00}",
            MaxArchiveDays = 90,
            MaxArchiveFiles = -1
        };
        ConsoleTarget console = new("console") { Layout = layout };
        LoggingConfiguration logging = new();
        NLog.LogLevel minimum = NLog.LogLevel.FromString(configuration["Logging:LogLevel:Default"] ?? "Information");
        NLog.LogLevel framework = NLog.LogLevel.FromString(configuration["Logging:LogLevel:Microsoft.AspNetCore"] ?? "Warning");
        LoggingRule frameworkRule = new("Microsoft.AspNetCore*", framework, NLog.LogLevel.Fatal, console)
        {
            Final = true,
            FinalMinLevel = framework
        };
        frameworkRule.Targets.Add(file);
        logging.LoggingRules.Add(frameworkRule);
        logging.AddRule(minimum, NLog.LogLevel.Fatal, console);
        logging.AddRule(minimum, NLog.LogLevel.Fatal, file);
        return new LogFactory { Configuration = logging };
    }
}