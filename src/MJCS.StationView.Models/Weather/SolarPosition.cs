using MJCS.StationView.Models.Station;

namespace MJCS.StationView.Models.Weather;

/// <summary>Calculates daylight using NOAA's approximate solar position equations.</summary>
public static class SolarPosition
{
    /// <summary>Tests whether the sun is above the conventional sunrise/sunset horizon.</summary>
    /// <param name="instant">The instant to evaluate.</param>
    /// <param name="location">Latitude and east-positive longitude in degrees.</param>
    /// <returns>Whether daylight is present, including solar-disc/refraction allowance.</returns>
    public static bool IsDaylight(DateTimeOffset instant, StationLocation location)
    {
        // UTC avoids dependence on the host time zone or daylight-saving clock changes.
        DateTime utc = instant.UtcDateTime;
        double minutes = utc.TimeOfDay.TotalMinutes;
        double yearDays = DateTime.IsLeapYear(utc.Year) ? 366 : 365;
        double gamma = 2 * Math.PI / yearDays * (utc.DayOfYear - 1 + (minutes / 60 - 12) / 24);
        double equation = 229.18 * (0.000075 + 0.001868 * Math.Cos(gamma) - 0.032077 * Math.Sin(gamma)
            - 0.014615 * Math.Cos(2 * gamma) - 0.040849 * Math.Sin(2 * gamma));
        double declination = 0.006918 - 0.399912 * Math.Cos(gamma) + 0.070257 * Math.Sin(gamma)
            - 0.006758 * Math.Cos(2 * gamma) + 0.000907 * Math.Sin(2 * gamma)
            - 0.002697 * Math.Cos(3 * gamma) + 0.00148 * Math.Sin(3 * gamma);
        double hourAngle = (minutes + equation + 4 * location.Longitude) / 4 - 180;
        double latitude = location.Latitude * Math.PI / 180;
        double cosineZenith = Math.Sin(latitude) * Math.Sin(declination)
            + Math.Cos(latitude) * Math.Cos(declination) * Math.Cos(hourAngle * Math.PI / 180);
        // -0.833° accounts for the solar disc and atmospheric refraction at the horizon.
        // Comparing altitude directly also handles polar day/night without an invalid sunrise arccos.
        return cosineZenith >= Math.Sin(-0.833 * Math.PI / 180);
    }
}