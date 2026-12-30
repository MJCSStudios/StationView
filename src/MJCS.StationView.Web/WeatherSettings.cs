using System.Net;

namespace MJCS.StationView.Web
{
	/// <summary>Holds the resolved configuration for station uploads, storage, and calendar reports.</summary>
	/// <param name="allowedStationIp">The accepted upload source, or <see langword="null"/> to accept any source.</param>
	/// <param name="uploadIntervalSeconds">The expected time between station uploads.</param>
	/// <param name="databasePath">The absolute path to the SQLite database.</param>
	/// <param name="timeZone">The console's time zone for calendar periods.</param>
	internal sealed class WeatherSettings(IPAddress? allowedStationIp, int uploadIntervalSeconds, string databasePath, TimeZoneInfo timeZone)
	{
		/// <summary>The accepted upload source, or <see langword="null"/> to accept any source.</summary>
		public IPAddress? AllowedStationIp { get; init; } = allowedStationIp;

		/// <summary>The expected time between station uploads.</summary>
		public int UploadIntervalSeconds { get; init; } = uploadIntervalSeconds;

		/// <summary>The absolute path to the SQLite database.</summary>
		public string DatabasePath { get; init; } = databasePath;

		/// <summary>The console's time zone for calendar periods.</summary>
		public TimeZoneInfo TimeZone { get; init; } = timeZone;

		/// <summary>Resolves settings from the Weather configuration section and applies defaults.</summary>
		/// <param name="configuration">The merged application configuration.</param>
		/// <param name="contentRootPath">The base directory for a relative database path.</param>
		/// <returns>The resolved application settings.</returns>
		public static WeatherSettings Load(IConfiguration configuration, string contentRootPath)
		{
			string? stationAddress = configuration["Weather:StationIp"];
			IPAddress? allowedIp = string.IsNullOrWhiteSpace(stationAddress) ? null : IPAddress.Parse(stationAddress).MapToIPv6();
			int interval = configuration.GetValue("Weather:UploadIntervalSeconds", 60);
			// Resolve storage against the host content root so launch directories cannot change its location.
			string databasePath = Path.GetFullPath(configuration["Weather:Database"] ?? "data/weather.sqlite", contentRootPath);
			TimeZoneInfo timeZone = TimeZoneInfo.FindSystemTimeZoneById(configuration["Weather:TimeZone"] ?? "America/Los_Angeles");

			return new WeatherSettings(allowedIp, interval, databasePath, timeZone);
		}
	}
}