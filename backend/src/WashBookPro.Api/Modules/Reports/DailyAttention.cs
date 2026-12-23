using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Common.Formatting;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reports.Dtos;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Washes;
using WashBookPro.Api.Modules.Washes.Dtos;
using WashBookPro.Api.Modules.Washes.Entities;

namespace WashBookPro.Api.Modules.Reports;

// What on a day deserves the owner's look. Every query relies on the tenant filter, so
// call it only for the signed-in tenant.
internal static class DailyAttention
{
    private static readonly string[] WashActions = ["wash.corrected", "wash.voided", "wash.extra_added"];

    private static readonly NumberFormatInfo SerbianNumbers =
        new() { NumberGroupSeparator = ".", NumberDecimalSeparator = "," };

    private sealed record ExtraRow(Guid ServiceId, string Name, decimal PriceRsd);

    private sealed record WashRow(
        Guid Id,
        Guid? ReservationId,
        string PlateNumber,
        string ServiceName,
        DateTime StartedAt,
        DateTime? CompletedAt,
        DateTime? VoidedAt,
        decimal ListPriceRsd,
        decimal? PriceRsd,
        string? PriceReason,
        PaymentMethod? PaymentMethod,
        NamedRef StartedBy,
        NamedRef? CompletedBy,
        List<ExtraRow> Extras);

    public static async Task<List<AttentionItem>> BuildAsync(
        AppDbContext db, DateTime start, DateTime end, DateTime now)
    {
        // The washes of the day (completed, or else started, on it) and those still open.
        var washes = await SelectWashes(db.Washes.Where(w =>
                (w.CompletedAt ?? w.StartedAt) >= start && (w.CompletedAt ?? w.StartedAt) < end
                || w.CompletedAt == null && w.VoidedAt == null && w.StartedAt < end))
            .ToDictionaryAsync(w => w.Id);

        bool OfTheDay(WashRow w) => (w.CompletedAt ?? w.StartedAt) >= start && (w.CompletedAt ?? w.StartedAt) < end;

        // What was done on this day, and what was done on any day to a wash of this day:
        // a later correction changes this day's money.
        var dayWashIds = washes.Values.Where(OfTheDay).Select(w => w.Id).ToList();
        var changes = await db.AuditLogs
            .AsNoTracking()
            .Where(a => a.EntityType == nameof(Wash) && WashActions.Contains(a.Action)
                && (a.At >= start && a.At < end || dayWashIds.Contains(a.EntityId)))
            .ToListAsync();

        var otherIds = changes.Select(a => a.EntityId).Where(id => !washes.ContainsKey(id)).Distinct().ToList();
        if (otherIds.Count > 0)
        {
            foreach (var wash in await SelectWashes(db.Washes.Where(w => otherIds.Contains(w.Id))).ToListAsync())
                washes.Add(wash.Id, wash);
        }

        var workerIds = changes.Select(a => a.ActorWorkerId).OfType<Guid>().Distinct().ToList();
        var workers = await db.Workers
            .Where(w => workerIds.Contains(w.Id))
            .Select(w => new NamedRef(w.Id, w.Name))
            .ToDictionaryAsync(w => w.Id);
        NamedRef? Actor(AuditLog row) =>
            row.ActorWorkerId is { } id && workers.TryGetValue(id, out var worker) ? worker : null;

        var items = new List<AttentionItem>();

        void AddWash(string kind, DateTime at, WashRow wash, NamedRef? worker, string text) => items.Add(
            new AttentionItem(kind, at, wash.Id, wash.ReservationId, wash.PlateNumber, null, null, worker, text));

        foreach (var wash in washes.Values)
        {
            if (wash.CompletedAt == null && wash.VoidedAt == null && wash.StartedAt < end)
            {
                AddWash("unfinished", wash.StartedAt, wash, wash.StartedBy,
                    $"Nije naplaćeno. Usluga: {wash.ServiceName}, po cenovniku {Money(wash.ListPriceRsd)} RSD.");
            }

            if (wash.VoidedAt == null && wash.CompletedAt is { } completedAt && OfTheDay(wash)
                && wash.PriceRsd is { } price && price < wash.ListPriceRsd)
            {
                AddWash("price_lowered", completedAt, wash, wash.CompletedBy,
                    $"Cenovnik {Money(wash.ListPriceRsd)}, naplaćeno {Money(price)}.{Reason(wash.PriceReason)}");
            }
        }

        foreach (var row in changes)
        {
            var wash = washes[row.EntityId];
            switch (row.Action)
            {
                case "wash.corrected":
                    AddWash("corrected", row.At, wash, Actor(row), CorrectionText(row));
                    break;
                case "wash.voided":
                    var amount = wash is { PriceRsd: { } charged, PaymentMethod: { } method }
                        ? $"Stornirano pranje od {Money(charged)} RSD ({Payment((int)method)})."
                        : "Stornirano pranje koje nije naplaćeno.";
                    AddWash("voided", row.At, wash, wash.CompletedBy ?? wash.StartedBy, amount + Reason(row.Reason));
                    break;
                default:
                    var serviceId = Values(row.NewValue)["serviceId"].GetGuid();
                    // An audit row without its extra is left out rather than failing the report.
                    if (wash.Extras.FirstOrDefault(e => e.ServiceId == serviceId) is { } extra)
                        AddWash("extra_added", row.At, wash, Actor(row), $"+ {extra.Name} {Money(extra.PriceRsd)} RSD");
                    break;
            }
        }

        await AddPlateDifferencesAsync(db, washes.Values.Where(w => w.VoidedAt == null && OfTheDay(w)), AddWash);
        await AddReservationsAsync(db, start, end, items);
        await AddUnresolvedAsync(db, start, end, now, items);

        return items.OrderBy(i => i.At).ThenBy(i => i.Kind).ThenBy(i => i.WashId ?? i.ReservationId).ToList();
    }

    private static IQueryable<WashRow> SelectWashes(IQueryable<Wash> washes) => washes.Select(w => new WashRow(
        w.Id,
        w.ReservationId,
        w.PlateNumber,
        w.Service.Name,
        w.StartedAt,
        w.CompletedAt,
        w.VoidedAt,
        w.ListPriceRsd,
        w.PriceRsd,
        w.PriceReason,
        w.PaymentMethod,
        new NamedRef(w.StartedBy.Id, w.StartedBy.Name),
        w.CompletedBy == null ? null : new NamedRef(w.CompletedBy.Id, w.CompletedBy.Name),
        w.Extras.Select(e => new ExtraRow(e.ServiceId, e.Service.Name, e.PriceRsd)).ToList()));

    private static async Task AddPlateDifferencesAsync(
        AppDbContext db, IEnumerable<WashRow> washes, Action<string, DateTime, WashRow, NamedRef?, string> add)
    {
        var reserved = washes.Where(w => w.ReservationId != null).ToList();
        if (reserved.Count == 0) return;

        var ids = reserved.Select(w => w.ReservationId!.Value).ToList();
        var plates = await db.Reservations
            .Where(r => ids.Contains(r.Id) && r.PlateNumber != null)
            .ToDictionaryAsync(r => r.Id, r => r.PlateNumber!);

        foreach (var wash in reserved)
        {
            // Compared as the wash stores it. What cannot be read as a plate is skipped.
            if (plates.TryGetValue(wash.ReservationId!.Value, out var entered)
                && PlateNumber.Normalize(entered, out _) is { } plate
                && plate != wash.PlateNumber)
            {
                add("plate_differs", wash.StartedAt, wash, wash.StartedBy,
                    $"U rezervaciji: {plate}, na pranju: {wash.PlateNumber}.");
            }
        }
    }

    // Reservations of the day that were marked as no-show, or cancelled once their time
    // had come or, by anyone but the owner, at any time before it. When and by whom is known
    // only from the audit log.
    private static async Task AddReservationsAsync(
        AppDbContext db, DateTime start, DateTime end, List<AttentionItem> items)
    {
        var reservations = await db.Reservations
            .Where(r => r.StartsAt >= start && r.StartsAt < end
                && (r.Status == ReservationStatus.Cancelled || r.Status == ReservationStatus.NoShow))
            .Select(r => new
            {
                r.Id,
                r.StartsAt,
                r.Status,
                r.PlateNumber,
                CustomerName = r.Customer.Name,
                CustomerPhone = r.Customer.Phone,
                ServiceName = r.Service.Name,
            })
            .ToListAsync();
        if (reservations.Count == 0) return;

        var ids = reservations.Select(r => r.Id).ToList();
        var rows = await db.AuditLogs
            .Where(a => a.EntityType == nameof(Reservation) && a.Action == "reservation.status"
                && ids.Contains(a.EntityId))
            .Select(a => new
            {
                a.EntityId,
                a.At,
                a.NewValue,
                a.ActorWorkerId,
                a.ActorUserId,
                Worker = db.Workers
                    .Where(w => w.Id == a.ActorWorkerId)
                    .Select(w => new NamedRef(w.Id, w.Name))
                    .FirstOrDefault(),
            })
            .ToListAsync();

        // The owner's account without a PIN is the owner.
        var userIds = rows.Select(a => a.ActorUserId).OfType<Guid>().Distinct().ToList();
        var owners = (await db.Users.Where(u => userIds.Contains(u.Id) && u.Role == "Owner")
            .Select(u => u.Id).ToListAsync()).ToHashSet();

        foreach (var r in reservations)
        {
            var change = rows
                .Where(a => a.EntityId == r.Id && Values(a.NewValue)["status"].GetInt32() == (int)r.Status)
                .MaxBy(a => a.At);
            var kind = "no_show";
            var detail = "";
            if (r.Status == ReservationStatus.Cancelled)
            {
                // A cancellation without a known time is not suspicious.
                if (change is null) continue;
                if (change.At > r.StartsAt)
                {
                    kind = "cancelled_after_start";
                }
                else if (change.ActorWorkerId is null && change.ActorUserId is { } userId && owners.Contains(userId))
                {
                    continue;
                }
                else if (BelgradeDay.DateOf(change.At) == BelgradeDay.DateOf(r.StartsAt))
                {
                    kind = "cancelled_same_day";
                    detail = $", otkazano u {Term(change.At)}";
                }
                else
                {
                    kind = "cancelled_before_day";
                    detail = $", otkazano {SerbianDateFormatter.FormatDate(BelgradeDay.ToLocal(change.At))} u {Term(change.At)}";
                }
            }

            items.Add(new AttentionItem(
                kind,
                change?.At ?? r.StartsAt,
                null,
                r.Id,
                r.PlateNumber,
                r.CustomerName,
                r.CustomerPhone,
                change?.Worker,
                $"Termin u {Term(r.StartsAt)}{detail}. Usluga: {r.ServiceName}."));
        }
    }

    // Reservations of the day whose time is over with nothing to show for it: no wash that
    // counts and nobody marked the customer as not arrived.
    private static async Task AddUnresolvedAsync(
        AppDbContext db, DateTime start, DateTime end, DateTime now, List<AttentionItem> items)
    {
        var reservations = await db.Reservations
            .Where(r => r.StartsAt >= start && r.StartsAt < end && r.EndsAt < now
                && (r.Status == ReservationStatus.Pending || r.Status == ReservationStatus.Confirmed)
                && !db.Washes.Any(w => w.ReservationId == r.Id && w.VoidedAt == null))
            .Select(r => new
            {
                r.Id,
                r.StartsAt,
                r.PlateNumber,
                CustomerName = r.Customer.Name,
                CustomerPhone = r.Customer.Phone,
                ServiceName = r.Service.Name,
                r.Service.PriceRsd,
            })
            .ToListAsync();

        items.AddRange(reservations.Select(r => new AttentionItem(
            "reservation_unresolved",
            r.StartsAt,
            null,
            r.Id,
            r.PlateNumber,
            r.CustomerName,
            r.CustomerPhone,
            null,
            $"Termin u {Term(r.StartsAt)}. Usluga: {r.ServiceName}, {Money(r.PriceRsd)} RSD. Nema pranja ni „Nije došao“.")));
    }

    private static string Term(DateTime startsAt) =>
        BelgradeDay.ToLocal(startsAt).ToString("HH:mm", CultureInfo.InvariantCulture);

    // The audit row holds only what changed.
    private static string CorrectionText(AuditLog row)
    {
        var (before, after) = (Values(row.OldValue), Values(row.NewValue));
        var parts = new List<string>();
        if (after.TryGetValue("priceRsd", out var price))
            parts.Add($"Cena {Money(before["priceRsd"].GetDecimal())} → {Money(price.GetDecimal())}.");
        if (after.TryGetValue("paymentMethod", out var method))
            parts.Add($"Plaćanje: {Payment(before["paymentMethod"].GetInt32())} → {Payment(method.GetInt32())}.");
        return string.Join(" ", parts) + Reason(row.Reason);
    }

    private static Dictionary<string, JsonElement> Values(string? json) =>
        json is null ? [] : JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json)!;

    private static string Payment(int method) => method == (int)PaymentMethod.Card ? "kartica" : "keš";

    private static string Money(decimal amount) =>
        amount.ToString(amount == decimal.Truncate(amount) ? "#,##0" : "#,##0.00", SerbianNumbers);

    private static string Reason(string? reason) =>
        string.IsNullOrEmpty(reason) ? "" : $" Razlog: {reason.TrimEnd('.')}.";
}
