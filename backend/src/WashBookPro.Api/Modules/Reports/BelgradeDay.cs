using System.Globalization;

namespace WashBookPro.Api.Modules.Reports;

// A Belgrade calendar day as the reports and the audit list read it.
internal static class BelgradeDay
{
    public const string DateError = "Unesite datum u formatu GGGG-MM-DD.";

    private static readonly TimeZoneInfo Zone = TimeZoneInfo.FindSystemTimeZoneById("Europe/Belgrade");

    // False also for the first and last day of the calendar, which have no UTC bounds.
    public static bool TryParse(string? value, out DateOnly day) =>
        DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out day)
        && day != DateOnly.MinValue && day != DateOnly.MaxValue;

    // [Start, End) as UTC instants: 23 or 25 hours on the days the clock changes.
    public static (DateTime Start, DateTime End) Bounds(DateOnly day) => (StartOf(day), StartOf(day.AddDays(1)));

    public static DateTime ToLocal(DateTime utc) => TimeZoneInfo.ConvertTimeFromUtc(utc, Zone);

    public static DateOnly DateOf(DateTime utc) => DateOnly.FromDateTime(ToLocal(utc));

    private static DateTime StartOf(DateOnly day) =>
        TimeZoneInfo.ConvertTimeToUtc(day.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified), Zone);
}
