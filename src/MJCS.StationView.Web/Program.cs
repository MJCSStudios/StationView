using MJCS.StationView.Persistence;
using MJCS.StationView.Web;
using MJCS.StationView.Web.Endpoints;
using MJCS.StationView.Web.Forecast;
using MJCS.StationView.Web.Logging;
using NLog.Extensions.Logging;

WebApplicationBuilder builder = WebApplication.CreateBuilder(args);
builder.Logging.ClearProviders();
builder.Logging.AddNLog(new NLogProviderOptions { ShutdownOnDispose = true }, services =>
    LocalLogging.Configure(builder.Configuration, services.GetRequiredService<WeatherSettings>()));
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = 16 * 1024);

builder.Services.AddSingleton(services => WeatherSettings.Load(
    services.GetRequiredService<IConfiguration>(), builder.Environment.ContentRootPath));
builder.Services.AddSingleton(services => new WeatherStore(
    services.GetRequiredService<WeatherSettings>().DatabasePath,
    services.GetRequiredService<ILogger<WeatherStore>>()));

builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddHttpClient("NwsForecast", client =>
{
    client.Timeout = TimeSpan.FromSeconds(20);
    client.DefaultRequestHeaders.UserAgent.ParseAdd("StationView/1.0");
    client.DefaultRequestHeaders.Accept.ParseAdd("application/geo+json");
});
builder.Services.AddSingleton(services => new ForecastService(
    services.GetRequiredService<WeatherStore>(),
    services.GetRequiredService<IHttpClientFactory>().CreateClient("NwsForecast"),
    services.GetRequiredService<TimeProvider>(),
    services.GetRequiredService<ILogger<ForecastService>>()));
builder.Services.AddHostedService(services => services.GetRequiredService<ForecastService>());

WebApplication app = builder.Build();
// Create the database at startup so schema or path errors surface before requests arrive.
app.Services.GetRequiredService<WeatherStore>();
app.Logger.LogInformation("StationView initialized with database {DatabasePath}",
    app.Services.GetRequiredService<WeatherSettings>().DatabasePath);
app.UseRouting();
app.UseMiddleware<RequestLoggingMiddleware>();
app.UseDefaultFiles();
app.UseStaticFiles();

app.MapStationEndpoints();
app.MapWeatherEndpoints();
app.MapSensorEndpoints();
app.MapSettingsEndpoints();
app.MapHistoryTableEndpoints();
app.MapGet("/api/forecast", (ForecastService forecast) => Results.Ok(forecast.Snapshot()));
app.MapGet("/api/forecast/hourly", (ForecastService forecast) => Results.Ok(forecast.Snapshot(true)));

app.Run();