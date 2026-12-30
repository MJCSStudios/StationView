using Microsoft.Data.Sqlite;

namespace MJCS.StationView.Tests;

internal sealed class TemporaryDatabase : IDisposable
{
    private readonly DirectoryInfo directory = Directory.CreateTempSubdirectory("stationview-tests-");

    public string Path => System.IO.Path.Combine(directory.FullName, "weather.sqlite");

    public void Dispose()
    {
        using SqliteConnection connection = new(
            new SqliteConnectionStringBuilder { DataSource = Path, DefaultTimeout = 5 }.ToString());
        SqliteConnection.ClearPool(connection);
        directory.Delete(recursive: true);
    }
}