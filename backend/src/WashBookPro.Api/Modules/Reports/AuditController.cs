using System.Globalization;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Common.Formatting;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reports.Dtos;
using WashBookPro.Api.Modules.Reports.Entities;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Modules.Workers.Entities;

namespace WashBookPro.Api.Modules.Reports;

// The change history of one Belgrade day, newest first, with names instead of ids.
[ApiController]
[Route("audit")]
[Authorize(Roles = "Owner")]
public class AuditController(AppDbContext db, ITenantContext tenantContext) : ControllerBase
{
    private const int PageSize = 50;
    private const string CursorError = "Neispravna oznaka stranice.";

    // Important as well: a charge below the list price (the only one with a reason), and
    // a cancellation or no-show.
    private static readonly string[] ImportantActions =
        ["wash.voided", "wash.corrected", "wash.extra_added", "worker.locked", "cash.saved"];

    private static readonly string CancelledJson = StatusJson(ReservationStatus.Cancelled);
    private static readonly string NoShowJson = StatusJson(ReservationStatus.NoShow);

    [HttpGet]
    public async Task<IActionResult> Get(
        [FromQuery] string? date, [FromQuery] bool important, [FromQuery] string? before)
    {
        if (tenantContext.TenantId is not { } tenantId
            || !await db.Tenants.AnyAsync(t => t.Id == tenantId))
            return Unauthorized();
        if (!BelgradeDay.TryParse(date, out var day)) return BadRequest(new { error = BelgradeDay.DateError });

        var (start, end) = BelgradeDay.Bounds(day);
        var query = db.AuditLogs.AsNoTracking().Where(a => a.At >= start && a.At < end);

        if (important)
        {
            query = query.Where(a => ImportantActions.Contains(a.Action)
                || a.Action == "wash.completed" && a.Reason != null
                || a.Action == "reservation.status"
                    && (EF.Functions.JsonContains(a.NewValue!, CancelledJson)
                        || EF.Functions.JsonContains(a.NewValue!, NoShowJson)));
        }

        if (!string.IsNullOrEmpty(before))
        {
            if (!TryReadCursor(before, out var at, out var id)) return BadRequest(new { error = CursorError });
            // Time and id together: rows of one save share the time.
            query = query.Where(a => EF.Functions.LessThan(
                ValueTuple.Create(a.At, a.Id), ValueTuple.Create(at, id)));
        }

        var rows = await query
            .OrderByDescending(a => a.At)
            .ThenByDescending(a => a.Id)
            .Take(PageSize + 1)
            .ToListAsync();

        var next = rows.Count > PageSize ? Cursor(rows[PageSize - 1]) : null;
        return Ok(new AuditPageResponse(await ToItemsAsync(rows.Take(PageSize).ToList()), next));
    }

    // A fixed number of queries for the whole page.
    private async Task<List<AuditItemResponse>> ToItemsAsync(List<AuditLog> rows)
    {
        var parsed = rows.Select(r => (Row: r, Old: Values(r.OldValue), New: Values(r.NewValue))).ToList();

        List<Guid> Subjects(string type) =>
            rows.Where(r => r.EntityType == type).Select(r => r.EntityId).Distinct().ToList();

        List<Guid> Referenced(params string[] fields) => parsed
            .SelectMany(p => new[] { p.Old, p.New })
            .SelectMany(values => fields.Select(f => values.TryGetValue(f, out var v) && v.TryGetGuid(out var id)
                ? id
                : (Guid?)null))
            .OfType<Guid>()
            .ToList();

        var workerIds = Subjects(nameof(Worker))
            .Concat(rows.Select(r => r.ActorWorkerId).OfType<Guid>())
            .Concat(Referenced("startedByWorkerId", "completedByWorkerId"))
            .Distinct().ToList();
        var bayIds = Referenced("bayId").Distinct().ToList();
        var serviceIds = Referenced("serviceId").Distinct().ToList();
        var userIds = rows.Select(r => r.ActorUserId).OfType<Guid>().Distinct().ToList();
        var washIds = Subjects(nameof(Wash));
        var reservationIds = Subjects(nameof(Reservation));
        var cashIds = Subjects(nameof(CashCount));

        var workers = await db.Workers.Where(w => workerIds.Contains(w.Id))
            .ToDictionaryAsync(w => w.Id, w => w.Name);
        var bays = await db.Bays.Where(b => bayIds.Contains(b.Id)).ToDictionaryAsync(b => b.Id, b => b.Name);
        var services = await db.Services.Where(s => serviceIds.Contains(s.Id))
            .ToDictionaryAsync(s => s.Id, s => s.Name);
        var owners = (await db.Users.Where(u => userIds.Contains(u.Id) && u.Role == "Owner")
            .Select(u => u.Id).ToListAsync()).ToHashSet();
        var plates = await db.Washes.Where(w => washIds.Contains(w.Id))
            .ToDictionaryAsync(w => w.Id, w => w.PlateNumber);
        var reservations = await db.Reservations.Where(r => reservationIds.Contains(r.Id))
            .Select(r => new { r.Id, Label = r.PlateNumber ?? r.Customer.Name })
            .ToDictionaryAsync(r => r.Id, r => r.Label);
        var cashDates = await db.CashCounts.Where(c => cashIds.Contains(c.Id))
            .ToDictionaryAsync(c => c.Id, c => c.Date);

        AuditActorResponse Actor(AuditLog row)
        {
            if (row.ActorWorkerId is { } workerId)
                return new AuditActorResponse("worker", workers.GetValueOrDefault(workerId));
            // A lockout happens on the tablet, whoever is signed in on it.
            var owner = row.Action != "worker.locked" && row.ActorUserId is { } userId && owners.Contains(userId);
            return new AuditActorResponse(owner ? "owner" : "terminal", null);
        }

        string? Label(AuditLog row) => row.EntityType switch
        {
            nameof(Wash) => plates.GetValueOrDefault(row.EntityId),
            nameof(Reservation) => reservations.GetValueOrDefault(row.EntityId),
            nameof(Worker) => workers.GetValueOrDefault(row.EntityId),
            nameof(CashCount) => cashDates.TryGetValue(row.EntityId, out var day)
                ? SerbianDateFormatter.FormatLong(day.ToDateTime(TimeOnly.MinValue))
                : null,
            _ => null,
        };

        // An id becomes the name it stands for; an id without a readable value is left out.
        AuditChangeResponse? Change(string field, JsonElement? old, JsonElement? @new)
        {
            var (name, names) = field switch
            {
                "bayId" => ("bayName", bays),
                "serviceId" => ("serviceName", services),
                "startedByWorkerId" or "completedByWorkerId" => ("workerName", workers),
                _ => (field, null),
            };
            if (names is null)
                return field.EndsWith("Id", StringComparison.Ordinal) ? null : new(field, old, @new);

            string? Name(JsonElement? value) =>
                value is { } v && v.TryGetGuid(out var id) ? names.GetValueOrDefault(id) : null;
            return new(name, Name(old), Name(@new));
        }

        List<AuditChangeResponse> Changes(Dictionary<string, JsonElement> old, Dictionary<string, JsonElement> @new)
        {
            JsonElement? Get(Dictionary<string, JsonElement> values, string field) =>
                values.TryGetValue(field, out var v) ? v : null;

            return @new.Keys.Union(old.Keys)
                // A save of the whole record repeats what did not change.
                .Where(f => !(old.TryGetValue(f, out var a) && @new.TryGetValue(f, out var b)
                    && JsonElement.DeepEquals(a, b)))
                .Select(f => Change(f, Get(old, f), Get(@new, f)))
                .OfType<AuditChangeResponse>()
                .ToList();
        }

        return parsed.Select(p => new AuditItemResponse(
            p.Row.Id,
            p.Row.At,
            p.Row.Action,
            IsImportant(p.Row, p.New),
            Actor(p.Row),
            new AuditSubjectResponse(p.Row.EntityType, p.Row.EntityId, Label(p.Row)),
            Changes(p.Old, p.New),
            p.Row.Reason)).ToList();
    }

    // The same rule as the filter of the query above.
    private static bool IsImportant(AuditLog row, Dictionary<string, JsonElement> newValue) =>
        ImportantActions.Contains(row.Action)
        || row.Action == "wash.completed" && row.Reason != null
        || row.Action == "reservation.status"
            && (ReservationStatus)newValue["status"].GetInt32()
                is ReservationStatus.Cancelled or ReservationStatus.NoShow;

    private static Dictionary<string, JsonElement> Values(string? json) =>
        json is null ? [] : JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json)!;

    private static string StatusJson(ReservationStatus status) =>
        JsonSerializer.Serialize(new { status = (int)status });

    private static string Cursor(AuditLog row) =>
        string.Create(CultureInfo.InvariantCulture, $"{row.At.Ticks}_{row.Id:N}");

    private static bool TryReadCursor(string cursor, out DateTime at, out Guid id)
    {
        at = default;
        id = default;
        var parts = cursor.Split('_');
        if (parts.Length != 2
            || !long.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var ticks)
            || ticks > DateTime.MaxValue.Ticks
            || !Guid.TryParseExact(parts[1], "N", out id))
            return false;

        at = new DateTime(ticks, DateTimeKind.Utc);
        return true;
    }
}
