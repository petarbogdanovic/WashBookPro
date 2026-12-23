using System.Data;
using System.Globalization;
using System.Linq.Expressions;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reservations;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Washes.Dtos;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Modules.Workers;
using WashBookPro.Api.Modules.Workers.Entities;

namespace WashBookPro.Api.Modules.Washes;

// Recording real washes (ADR-032). Writes need the worker who entered a PIN. The owner may
// also correct a wash, and only the owner may void one.
[ApiController]
[Route("washes")]
[Authorize(Roles = "Worker,Owner")]
public class WashesController(
    AppDbContext db,
    ITenantContext tenantContext,
    IWorkerContext workerContext,
    IAuditWriter audit,
    TimeProvider timeProvider) : ControllerBase
{
    private const decimal MaxPriceRsd = 1_000_000;
    private const int MaxExtrasPerCompletion = 10;
    private const string CorrectedAction = "wash.corrected";

    // 403 and not 401: the web client answers 401 by refreshing and repeating.
    private const string PinRequiredError = "Potreban je PIN radnika.";
    private const string WorkerInactiveError = "Radnik više nije aktivan.";
    private const string IdRequiredError = "ID pranja je obavezan.";
    private const string PlateError = "Unesite ispravnu tablicu (od 2 do 16 slova i cifara).";
    private const string PlateNotLatinError = "Unesite tablicu latinicom.";
    private const string BayNotFoundError = "Boks nije pronađen.";
    private const string ServiceNotFoundError = "Usluga nije pronađena.";
    private const string ReservationNotFoundError = "Rezervacija nije pronađena.";
    private const string ReservationStateError = "Iz ove rezervacije pranje ne može da se započne.";
    private const string ReservationTakenError = "Za ovu rezervaciju već postoji pranje.";
    private const string ReservationNotTodayError = "Pranje može da se započne samo iz rezervacije za današnji dan.";
    private const string IdTakenError = "Pranje sa ovim ID-jem već postoji.";
    private const string WashNotFoundError = "Pranje nije pronađeno.";
    private const string VoidedError = "Pranje je stornirano.";
    private const string AlreadyCompletedError = "Pranje je već naplaćeno sa drugim podacima.";
    private const string PaymentMethodError = "Izaberite način plaćanja.";
    private const string PriceError = "Unesite ispravnu cenu (od 0 do 1.000.000, najviše dve decimale).";
    private const string PriceReasonRequiredError = "Unesite razlog niže cene.";
    private const string ReasonTooLongError = "Razlog može imati najviše 200 znakova.";
    private const string VoidReasonRequiredError = "Unesite razlog storna.";
    private const string CorrectionReasonRequiredError = "Unesite razlog izmene.";
    private const string InProgressError = "Pranje još nije naplaćeno.";
    private const string AlreadyVoidedError = "Pranje je već stornirano sa drugim razlogom.";
    private const string PastDayError = "Prošle dane može da menja samo vlasnik.";
    private const string OwnerOnlyVoidError = "Pranje može da stornira samo vlasnik.";
    private const string DateError = "Unesite datum u formatu GGGG-MM-DD.";
    private const string ReservedServiceError = "Pranje iz rezervacije mora da ima rezervisanu uslugu.";
    private const string ExtraIdRequiredError = "ID dodatne usluge je obavezan.";
    private const string ExtraIdTakenError = "Dodatna usluga sa ovim ID-jem već postoji.";
    private const string ServiceAlreadyOnWashError = "Ova usluga je već na pranju.";
    private const string TooManyExtrasError = "Uz naplatu može da se doda najviše 10 usluga.";
    private const string ExtraAfterCompletionError = "Pranje je već naplaćeno, usluga ne može da se doda.";

    private static readonly TimeZoneInfo BelgradeTimeZone = TimeZoneInfo.FindSystemTimeZoneById("Europe/Belgrade");

    private static readonly Expression<Func<Wash, WashResponse>> ToResponse = w => new WashResponse(
        w.Id,
        w.ReservationId,
        w.PlateNumber,
        w.VoidedAt != null ? WashStatus.Voided
            : w.CompletedAt != null ? WashStatus.Completed
            : WashStatus.InProgress,
        w.StartedAt,
        w.CompletedAt,
        w.ListPriceRsd,
        w.PriceRsd,
        w.PriceReason,
        w.PaymentMethod,
        w.VoidedAt,
        w.VoidReason,
        new NamedRef(w.Bay.Id, w.Bay.Name),
        new NamedRef(w.Service.Id, w.Service.Name),
        new NamedRef(w.StartedBy.Id, w.StartedBy.Name),
        w.CompletedBy == null ? null : new NamedRef(w.CompletedBy.Id, w.CompletedBy.Name),
        // Filled in from the audit log, see WithLastCorrectionAsync.
        null,
        w.Extras
            .OrderBy(e => e.AddedAt)
            .ThenBy(e => e.Id)
            .Select(e => new WashExtraResponse(
                e.Id,
                new NamedRef(e.Service.Id, e.Service.Name),
                e.PriceRsd,
                new NamedRef(e.AddedBy.Id, e.AddedBy.Name),
                e.AddedAt))
            .ToList());

    [HttpPost]
    public async Task<IActionResult> Start([FromBody] StartWashRequest req)
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();
        var (worker, denied) = await GetActiveWorkerAsync(tenantId);
        if (worker is null) return denied!;

        if (req.Id == Guid.Empty) return BadRequest(new { error = IdRequiredError });
        if (PlateNumber.Normalize(req.PlateNumber, out var nonLatin) is not { } plate)
            return BadRequest(new { error = nonLatin ? PlateNotLatinError : PlateError });

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        // Serializes requests with the same wash id: a parallel repeat waits here and
        // then finds the committed wash below, before any check that the first one
        // has made false (the reservation is InProgress by then).
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT pg_advisory_xact_lock(hashtextextended({req.Id.ToString()}, 0))");

        var existing = await db.Washes.FirstOrDefaultAsync(w => w.Id == req.Id && w.TenantId == tenantId);
        if (existing is not null)
        {
            var same = existing.ReservationId == req.ReservationId
                && existing.BayId == req.BayId
                && existing.ServiceId == req.ServiceId
                && existing.PlateNumber == plate;
            return same ? Ok(await GetResponseAsync(req.Id)) : Conflict(new { error = IdTakenError });
        }

        Reservation? reservation = null;
        if (req.ReservationId is { } reservationId)
        {
            reservation = await db.LockReservationAsync(reservationId, tenantId);
            if (reservation is null) return NotFound(new { error = ReservationNotFoundError });
        }

        if (!await db.Bays.AnyAsync(b => b.Id == req.BayId && b.TenantId == tenantId && b.IsActive))
            return NotFound(new { error = BayNotFoundError });

        // The booked service is fixed; anything more is added as an extra.
        if (reservation is not null && req.ServiceId != reservation.ServiceId)
            return Conflict(new { error = ReservedServiceError });

        // A booked service that was deactivated since can still be washed.
        var service = await db.Services.FirstOrDefaultAsync(
            s => s.Id == req.ServiceId && s.TenantId == tenantId && (s.IsActive || reservation != null));
        if (service is null) return NotFound(new { error = ServiceNotFoundError });

        if (reservation is not null
            && reservation.Status is not (ReservationStatus.Pending or ReservationStatus.Confirmed))
            return Conflict(new { error = ReservationStateError });

        // Only today's reservations, by the Belgrade calendar, whoever starts.
        if (reservation is not null && BelgradeDate(reservation.StartsAt) != BelgradeToday())
            return Conflict(new { error = ReservationNotTodayError });

        // No availability check: a wash is a fact, the schedule is a plan (ADR-032).
        var wash = new Wash
        {
            Id = req.Id,
            TenantId = tenantId,
            ReservationId = reservation?.Id,
            BayId = req.BayId,
            ServiceId = service.Id,
            PlateNumber = plate,
            StartedByWorkerId = worker.Id,
            StartedAt = UtcNow(),
            ListPriceRsd = ToStoredPrice(service.PriceRsd),
        };
        db.Washes.Add(wash);

        audit.Add(nameof(Wash), wash.Id, "wash.started", oldValue: null, newValue: new
        {
            wash.ReservationId,
            wash.BayId,
            wash.ServiceId,
            wash.PlateNumber,
            wash.StartedByWorkerId,
            wash.StartedAt,
            wash.ListPriceRsd,
        });
        if (reservation is not null) audit.SetReservationStatus(reservation, ReservationStatus.InProgress);

        try
        {
            await db.SaveChangesAsync();
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException
        {
            SqlState: PostgresErrorCodes.UniqueViolation,
        } violation)
        {
            // The id belongs to another tenant (not visible above), or the reservation
            // already has a wash although its status was reset. Nothing is written.
            return Conflict(new
            {
                error = violation.ConstraintName == "PK_Washes" ? IdTakenError : ReservationTakenError,
            });
        }

        await transaction.CommitAsync();

        return StatusCode(StatusCodes.Status201Created, await GetResponseAsync(wash.Id));
    }

    // A service added to a wash in progress. There is no removal: if the customer changes
    // their mind, the wash is charged less, with a reason (ADR-032).
    [HttpPost("{id:guid}/extras")]
    public async Task<IActionResult> AddExtra(Guid id, [FromBody] WashExtraRequest req)
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();
        var (worker, denied) = await GetActiveWorkerAsync(tenantId);
        if (worker is null) return denied!;

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        // The lock keeps the total right next to other adds and a completion.
        var wash = await LockWashAsync(id, tenantId);
        if (wash is null) return NotFound(new { error = WashNotFoundError });
        if (req.Id == Guid.Empty) return BadRequest(new { error = ExtraIdRequiredError });

        if (await FindMissingExtrasAsync(wash, [req]) is not { } missing)
            return Conflict(new { error = ExtraIdTakenError });
        // A repeat succeeds even if the wash has been charged in the meantime.
        if (missing.Count == 0) return Ok(await GetResponseAsync(id));
        if (wash.VoidedAt is not null) return Conflict(new { error = VoidedError });
        if (wash.CompletedAt is not null) return Conflict(new { error = ExtraAfterCompletionError });
        if (await HasRepeatedServiceAsync(wash, missing))
            return Conflict(new { error = ServiceAlreadyOnWashError });

        if (await FindActiveServicesAsync(missing, tenantId) is not { } services)
            return NotFound(new { error = ServiceNotFoundError });
        AddExtraRow(wash, req.Id, services[req.ServiceId], worker.Id);

        try
        {
            await db.SaveChangesAsync();
        }
        catch (DbUpdateException ex) when (IsTakenExtraId(ex))
        {
            return Conflict(new { error = ExtraIdTakenError });
        }

        await transaction.CommitAsync();

        return Ok(await GetResponseAsync(id));
    }

    [HttpPost("{id:guid}/complete")]
    public async Task<IActionResult> Complete(Guid id, [FromBody] CompleteWashRequest req)
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();
        var (worker, denied) = await GetActiveWorkerAsync(tenantId);
        if (worker is null) return denied!;

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        var wash = await LockWashAsync(id, tenantId);
        if (wash is null) return NotFound(new { error = WashNotFoundError });
        if (wash.VoidedAt is not null) return Conflict(new { error = VoidedError });

        if (req.PaymentMethod is not { } paymentMethod || !Enum.IsDefined(paymentMethod))
            return BadRequest(new { error = PaymentMethodError });
        if (req.PriceRsd is not { } price || !IsValidPrice(price))
            return BadRequest(new { error = PriceError });

        var sent = req.Extras ?? [];
        if (sent.Count > MaxExtrasPerCompletion) return BadRequest(new { error = TooManyExtrasError });
        if (sent.Any(e => e is null || e.Id == Guid.Empty)) return BadRequest(new { error = ExtraIdRequiredError });
        var extras = sent.OfType<WashExtraRequest>().Distinct().ToList();
        if (extras.DistinctBy(e => e.Id).Count() != extras.Count
            || await FindMissingExtrasAsync(wash, extras) is not { } missing)
            return Conflict(new { error = ExtraIdTakenError });

        // A charged wash takes no more extras, so this is not a repeat.
        if (wash.CompletedAt is not null && missing.Count > 0)
            return Conflict(new { error = AlreadyCompletedError });

        if (await HasRepeatedServiceAsync(wash, missing))
            return Conflict(new { error = ServiceAlreadyOnWashError });

        if (await FindActiveServicesAsync(missing, tenantId) is not { } services)
            return NotFound(new { error = ServiceNotFoundError });
        var total = wash.ListPriceRsd + missing.Sum(e => ToStoredPrice(services[e.ServiceId].PriceRsd));

        // A reason is kept only for a price below the list price.
        string? reason = null;
        if (price < total)
        {
            reason = req.PriceReason?.Trim();
            if (string.IsNullOrEmpty(reason)) return BadRequest(new { error = PriceReasonRequiredError });
            if (reason.Length > Wash.ReasonMaxLength) return BadRequest(new { error = ReasonTooLongError });
        }

        if (wash.CompletedAt is not null)
        {
            var same = wash.PaymentMethod == paymentMethod && wash.PriceRsd == price && wash.PriceReason == reason;
            return same ? Ok(await GetResponseAsync(id)) : Conflict(new { error = AlreadyCompletedError });
        }

        foreach (var extra in missing)
            AddExtraRow(wash, extra.Id, services[extra.ServiceId], worker.Id);

        wash.CompletedAt = UtcNow();
        wash.CompletedByWorkerId = worker.Id;
        wash.PriceRsd = price;
        wash.PriceReason = reason;
        wash.PaymentMethod = paymentMethod;

        audit.Add(
            nameof(Wash),
            wash.Id,
            "wash.completed",
            oldValue: new { Status = WashStatus.InProgress },
            newValue: new
            {
                Status = WashStatus.Completed,
                wash.CompletedAt,
                wash.CompletedByWorkerId,
                wash.PriceRsd,
                wash.PriceReason,
                wash.PaymentMethod,
            },
            reason);

        if (wash.ReservationId is { } reservationId
            && await db.LockReservationAsync(reservationId, tenantId) is { } reservation
            && reservation.Status != ReservationStatus.Completed)
        {
            audit.SetReservationStatus(reservation, ReservationStatus.Completed);
        }

        try
        {
            await db.SaveChangesAsync();
        }
        catch (DbUpdateException ex) when (IsTakenExtraId(ex))
        {
            return Conflict(new { error = ExtraIdTakenError });
        }

        await transaction.CommitAsync();

        return Ok(await GetResponseAsync(id));
    }

    // Instead of deleting: the wash keeps its price and payment, and its reservation
    // is free for a new wash (ADR-032). Owner only: a worker who started a wash cannot
    // take it back. Checked here and not by role, so the 403 says why.
    [HttpPost("{id:guid}/void")]
    public async Task<IActionResult> Void(Guid id, [FromBody] VoidWashRequest req)
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();
        if (!IsOwnerWithoutPin()) return Forbidden(OwnerOnlyVoidError);
        if (!Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId)) return Unauthorized();

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        var wash = await LockWashAsync(id, tenantId);
        if (wash is null) return NotFound(new { error = WashNotFoundError });

        var reason = req.Reason?.Trim();
        if (string.IsNullOrEmpty(reason)) return BadRequest(new { error = VoidReasonRequiredError });
        if (reason.Length > Wash.ReasonMaxLength) return BadRequest(new { error = ReasonTooLongError });

        if (wash.VoidedAt is not null)
        {
            return wash.VoidReason == reason
                ? Ok(await GetResponseAsync(id))
                : Conflict(new { error = AlreadyVoidedError });
        }

        var oldStatus = wash.CompletedAt is null ? WashStatus.InProgress : WashStatus.Completed;
        wash.VoidedAt = UtcNow();
        wash.VoidReason = reason;
        wash.VoidedByUserId = userId;

        audit.Add(
            nameof(Wash),
            wash.Id,
            "wash.voided",
            oldValue: new { Status = oldStatus },
            newValue: new
            {
                Status = WashStatus.Voided,
                wash.VoidedAt,
                wash.VoidedByUserId,
            },
            reason);

        if (wash.ReservationId is { } reservationId
            && await db.LockReservationAsync(reservationId, tenantId) is { } reservation
            && reservation.Status is ReservationStatus.InProgress or ReservationStatus.Completed)
        {
            audit.SetReservationStatus(reservation, ReservationStatus.Confirmed);
        }

        await db.SaveChangesAsync();
        await transaction.CommitAsync();

        return Ok(await GetResponseAsync(id));
    }

    // Corrects how a completed wash was charged. Who finished it and when stay.
    [HttpPatch("{id:guid}")]
    public async Task<IActionResult> Correct(Guid id, [FromBody] CorrectWashRequest req)
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();
        var isOwner = IsOwnerWithoutPin();
        if (!isOwner)
        {
            var (worker, denied) = await GetActiveWorkerAsync(tenantId);
            if (worker is null) return denied!;
        }

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        var wash = await LockWashAsync(id, tenantId);
        if (wash is null) return NotFound(new { error = WashNotFoundError });
        if (!isOwner && IsFromPastDay(wash)) return Forbidden(PastDayError);
        if (wash.VoidedAt is not null) return Conflict(new { error = VoidedError });
        if (wash.CompletedAt is null) return Conflict(new { error = InProgressError });

        if (req.PaymentMethod is not { } paymentMethod || !Enum.IsDefined(paymentMethod))
            return BadRequest(new { error = PaymentMethodError });
        if (req.PriceRsd is not { } price || !IsValidPrice(price))
            return BadRequest(new { error = PriceError });
        var reason = req.Reason?.Trim();
        if (string.IsNullOrEmpty(reason)) return BadRequest(new { error = CorrectionReasonRequiredError });
        if (reason.Length > Wash.ReasonMaxLength) return BadRequest(new { error = ReasonTooLongError });

        // The price reason belongs to the price: it stays while the price does.
        var priceReason = price == wash.PriceRsd ? wash.PriceReason
            : price < wash.ListPriceRsd ? reason
            : null;

        // The audit row holds only what changed.
        var oldValue = new Dictionary<string, object?>();
        var newValue = new Dictionary<string, object?>();
        void Track(string name, object? before, object? after)
        {
            if (Equals(before, after)) return;
            oldValue[name] = before;
            newValue[name] = after;
        }

        Track("priceRsd", wash.PriceRsd, price);
        Track("paymentMethod", wash.PaymentMethod, paymentMethod);
        Track("priceReason", wash.PriceReason, priceReason);
        if (newValue.Count == 0) return Ok(await GetResponseAsync(id));

        wash.PriceRsd = price;
        wash.PaymentMethod = paymentMethod;
        wash.PriceReason = priceReason;
        audit.Add(nameof(Wash), wash.Id, CorrectedAction, oldValue, newValue, reason);

        await db.SaveChangesAsync();
        await transaction.CommitAsync();

        return Ok(await GetResponseAsync(id));
    }

    // Washes started or completed on a Belgrade day. Today also lists every wash still
    // in progress from earlier days, so none is forgotten.
    [HttpGet]
    public async Task<IActionResult> GetByDate([FromQuery] string? date)
    {
        if (!DateOnly.TryParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day)
            || day == DateOnly.MinValue || day == DateOnly.MaxValue)
            return BadRequest(new { error = DateError });

        var dayStart = ToUtcDayStart(day);
        var nextDayStart = ToUtcDayStart(day.AddDays(1));
        var isToday = day == BelgradeToday();

        var washes = await db.Washes
            .Where(w =>
                (w.StartedAt >= dayStart && w.StartedAt < nextDayStart)
                || (w.CompletedAt >= dayStart && w.CompletedAt < nextDayStart)
                || (isToday && w.CompletedAt == null && w.VoidedAt == null && w.StartedAt < dayStart))
            .OrderBy(w => w.StartedAt)
            .ThenBy(w => w.Id)
            .Select(ToResponse)
            .ToListAsync();

        return Ok(await WithLastCorrectionAsync(washes));
    }

    // The requested extras that are not on the wash yet. Null when an id is already used
    // for something else. Another tenant's id is not visible here and fails on the insert.
    private async Task<List<WashExtraRequest>?> FindMissingExtrasAsync(Wash wash, List<WashExtraRequest> requested)
    {
        if (requested.Count == 0) return requested;

        var ids = requested.Select(e => e.Id).ToList();
        var stored = await db.WashExtras
            .Where(e => ids.Contains(e.Id) && e.TenantId == wash.TenantId)
            .ToDictionaryAsync(e => e.Id);

        if (requested.Any(r => stored.TryGetValue(r.Id, out var e)
            && (e.WashId != wash.Id || e.ServiceId != r.ServiceId)))
            return null;

        return requested.Where(r => !stored.ContainsKey(r.Id)).ToList();
    }

    // Whether adding these would put a service on the wash twice. Checked before the
    // services are looked up, so a deactivated one is still reported as already there.
    // The caller holds the wash row lock; the unique index backs it up.
    private async Task<bool> HasRepeatedServiceAsync(Wash wash, List<WashExtraRequest> added)
    {
        if (added.Count == 0) return false;

        var ids = added.Select(e => e.ServiceId).ToList();
        return ids.Contains(wash.ServiceId)
            || ids.Distinct().Count() != ids.Count
            || await db.WashExtras.AnyAsync(
                e => e.WashId == wash.Id && e.TenantId == wash.TenantId && ids.Contains(e.ServiceId));
    }

    // Null when any of the services is unknown, inactive or another tenant's.
    private async Task<Dictionary<Guid, Service>?> FindActiveServicesAsync(
        List<WashExtraRequest> extras, Guid tenantId)
    {
        if (extras.Count == 0) return [];

        var ids = extras.Select(e => e.ServiceId).Distinct().ToList();
        var services = await db.Services
            .Where(s => ids.Contains(s.Id) && s.TenantId == tenantId && s.IsActive)
            .ToDictionaryAsync(s => s.Id);

        return services.Count == ids.Count ? services : null;
    }

    // Adds the row, the new total and the audit row; the caller saves.
    private void AddExtraRow(Wash wash, Guid extraId, Service service, Guid workerId)
    {
        var extra = new WashExtra
        {
            Id = extraId,
            TenantId = wash.TenantId,
            WashId = wash.Id,
            ServiceId = service.Id,
            PriceRsd = ToStoredPrice(service.PriceRsd),
            AddedByWorkerId = workerId,
            AddedAt = UtcNow(),
        };
        db.WashExtras.Add(extra);

        var oldTotal = wash.ListPriceRsd;
        wash.ListPriceRsd += extra.PriceRsd;

        audit.Add(
            nameof(Wash),
            wash.Id,
            "wash.extra_added",
            oldValue: new { ListPriceRsd = oldTotal },
            newValue: new { ExtraId = extra.Id, extra.ServiceId, extra.PriceRsd, wash.ListPriceRsd });
    }

    private static bool IsTakenExtraId(DbUpdateException ex) => ex.InnerException is PostgresException
    {
        SqlState: PostgresErrorCodes.UniqueViolation,
        ConstraintName: "PK_WashExtras",
    };

    // Rounded to the column's scale before saving, so the audit row holds the stored value.
    private static decimal ToStoredPrice(decimal price) => decimal.Round(price, 2, MidpointRounding.AwayFromZero);

    private async Task<(Worker? Worker, IActionResult? Denied)> GetActiveWorkerAsync(Guid tenantId)
    {
        if (workerContext.WorkerId is not { } workerId)
            return (null, Forbidden(PinRequiredError));

        var worker = await db.Workers
            .FirstOrDefaultAsync(w => w.Id == workerId && w.TenantId == tenantId && w.IsActive);

        return worker is null ? (null, Forbidden(WorkerInactiveError)) : (worker, null);
    }

    // The dashboard login. A terminal token always has role Worker.
    private bool IsOwnerWithoutPin() => workerContext.WorkerId is null && User.IsInRole("Owner");

    // Past days are read-only on the terminal. A wash still in progress is not past.
    private bool IsFromPastDay(Wash wash) =>
        wash.CompletedAt is { } completedAt && completedAt < ToUtcDayStart(BelgradeToday());

    private DateOnly BelgradeToday() => BelgradeDate(UtcNow());

    private static DateOnly BelgradeDate(DateTime utc) =>
        DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(utc, BelgradeTimeZone));

    private static bool IsValidPrice(decimal price) =>
        price >= 0 && price <= MaxPriceRsd && decimal.Round(price, 2) == price;

    private ObjectResult Forbidden(string error) =>
        StatusCode(StatusCodes.Status403Forbidden, new { error });

    private Task<Wash?> LockWashAsync(Guid id, Guid tenantId) =>
        db.Washes
            .FromSqlInterpolated(
                $"""SELECT * FROM "Washes" WHERE "Id" = {id} AND "TenantId" = {tenantId} FOR UPDATE""")
            .FirstOrDefaultAsync();

    private async Task<WashResponse> GetResponseAsync(Guid id)
    {
        var wash = await db.Washes.Where(w => w.Id == id).Select(ToResponse).SingleAsync();
        return (await WithLastCorrectionAsync([wash]))[0];
    }

    // One query for all the washes of the answer.
    private async Task<List<WashResponse>> WithLastCorrectionAsync(List<WashResponse> washes)
    {
        if (washes.Count == 0) return washes;

        var ids = washes.Select(w => w.Id).ToList();
        var corrections = await db.AuditLogs
            .Where(a => a.EntityType == nameof(Wash) && ids.Contains(a.EntityId) && a.Action == CorrectedAction)
            .Select(a => new
            {
                a.EntityId,
                a.At,
                By = db.Workers
                    .Where(w => w.Id == a.ActorWorkerId)
                    .Select(w => new NamedRef(w.Id, w.Name))
                    .FirstOrDefault(),
            })
            .ToListAsync();

        var latest = corrections
            .GroupBy(c => c.EntityId)
            .ToDictionary(g => g.Key, g => g.MaxBy(c => c.At)!);

        return washes
            .Select(w => latest.TryGetValue(w.Id, out var c)
                ? w with { LastCorrection = new LastCorrection(c.At, c.By) }
                : w)
            .ToList();
    }

    // Postgres keeps microseconds; anything finer would make the audit row differ
    // from the stored wash.
    private DateTime UtcNow()
    {
        var now = timeProvider.GetUtcNow().UtcDateTime;
        return now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond));
    }

    private static DateTime ToUtcDayStart(DateOnly day) =>
        TimeZoneInfo.ConvertTimeToUtc(day.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified), BelgradeTimeZone);
}
