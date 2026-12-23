using System.Globalization;
using WashBookPro.Api.Modules.Tenants.Entities;

namespace WashBookPro.Api.Modules.Tenants;

// One day as the API sends and receives it: times as "HH:mm", both null when closed.
public sealed record OpeningHoursItem(int Day, string? OpensAt, string? ClosesAt);

// The one place that decides when a tenant is open.
internal static class OpeningHours
{
    private static readonly TimeZoneInfo BelgradeTimeZone = TimeZoneInfo.FindSystemTimeZoneById("Europe/Belgrade");

    public static int DayOf(DateOnly date) => date.DayOfWeek == DayOfWeek.Sunday ? 7 : (int)date.DayOfWeek;

    // A day without a row works as before the table existed: the tenant's own times,
    // then 08:00 and 18:00.
    public static (TimeOnly? OpensAt, TimeOnly? ClosesAt) Of(Tenant tenant, TenantOpeningHours? row) =>
        row is null
            ? (tenant.OpeningTime ?? new TimeOnly(8, 0), tenant.ClosingTime ?? new TimeOnly(18, 0))
            : (row.OpensAt, row.ClosesAt);

    public static List<OpeningHoursItem> Week(Tenant tenant, IReadOnlyCollection<TenantOpeningHours> rows) =>
        Enumerable.Range(1, 7)
            .Select(day =>
            {
                var (opens, closes) = Of(tenant, rows.FirstOrDefault(r => r.Day == day));
                return new OpeningHoursItem(day, Format(opens), Format(closes));
            })
            .ToList();

    // The open interval of a date as true UTC instants. Null when closed.
    public static (DateTime Start, DateTime End)? ToUtc(DateOnly date, TimeOnly? opensAt, TimeOnly? closesAt) =>
        opensAt is { } opens && closesAt is { } closes ? (ToUtc(date, opens), ToUtc(date, closes)) : null;

    // Through the zone's DST rules. A time the spring change skips moves to the first
    // one that exists; a time the autumn change repeats is read as standard time.
    private static DateTime ToUtc(DateOnly date, TimeOnly time)
    {
        var local = date.ToDateTime(time, DateTimeKind.Unspecified);
        while (BelgradeTimeZone.IsInvalidTime(local))
            local = local.AddMinutes(1);
        return TimeZoneInfo.ConvertTimeToUtc(local, BelgradeTimeZone);
    }

    private static string? Format(TimeOnly? time) => time?.ToString("HH:mm", CultureInfo.InvariantCulture);
}
