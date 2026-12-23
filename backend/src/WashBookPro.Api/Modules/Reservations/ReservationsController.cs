using System.Data;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using WashBookPro.Api.Common.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.RateLimiting;
using WashBookPro.Api.Common.Extensions;
using WashBookPro.Api.Modules.Tenants;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Common.Email;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Washes;

namespace WashBookPro.Api.Modules.Reservations;

[ApiController]
[Route("[controller]")]
public partial class ReservationsController : ControllerBase
{
    // Matches the (naive-local-tagged-as-Utc) coordinate space dayStart/dayEnd
    // already use in GetAvailability — see the "sub-30-min cutoff" comment there.
    private static readonly TimeZoneInfo BelgradeTimeZone = TimeZoneInfo.FindSystemTimeZoneById("Europe/Belgrade");

    // Gap between consecutive slot starts, on top of the service duration — worker
    // breather / cushion for running late. Not part of Reservation.EndsAt (that stays
    // pure wash duration) and not part of the overlap check — it only spaces out
    // candidate slot starts in GetAvailability's loop.
    private const int SlotBufferMinutes = 15;

    // How far ahead a customer books online: GET /availability offers no earlier slot.
    private static readonly TimeSpan MinimumBookingNotice = TimeSpan.FromMinutes(30);

    // POST /reservations allows this much for the time spent filling in the form.
    private static readonly TimeSpan BookingFormTolerance = TimeSpan.FromMinutes(10);

    // The last Belgrade calendar date a customer can book online, counted from today.
    private const int MaximumBookingDaysAhead = 60;

    private static readonly string TooFarAheadError =
        $"Online rezervacija je moguća najviše {MaximumBookingDaysAhead} dana unapred.";

    // The name and the plate of a public booking go into an email sent to an address the
    // visitor typed, so neither may carry a link or an address. See LooksLikeLink.
    private static readonly string[] LinkParts = ["/", ":", "@", "www."];

    private const string LinkInNameError =
        "Ime ne sme da sadrži „/“, „:“, „@“, „www.“ ni tačku iza koje odmah slede slova (kao u „sajt.com“). Posle tačke ostavite razmak.";

    private const string LinkInPlateError =
        "Tablica ne sme da sadrži „/“, „:“, „@“, „www.“ ni tačku iza koje odmah slede slova. Unesite samo registarsku oznaku.";

    // Far above any valid booking body.
    private const int BookingBodyLimit = 16 * 1024;

    private const string NotFoundError = "Rezervacija nije pronađena.";
    private const string InProgressError = "Pranje je već u toku.";
    private const string CompletedError = "Rezervacija je već završena.";
    private const string CancelledError = "Rezervacija je otkazana.";
    private const string NoShowError = "Rezervacija je označena kao „nije došao“.";
    private const string NotStartedError = "Termin još nije počeo.";
    private const string UnsupportedStatusError = "Ovaj status ne može da se postavi.";
    private const string PastDayError = "Rezervaciju iz prošlih dana može da otkaže ili označi samo vlasnik.";

    private readonly AppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly IEmailService _emailService;
    private readonly ILogger<ReservationsController> _logger;
    private readonly IAuditWriter _audit;
    private readonly TimeProvider _timeProvider;

    public ReservationsController(AppDbContext db, ITenantContext tenantContext, IEmailService emailService, ILogger<ReservationsController> logger, IAuditWriter audit, TimeProvider timeProvider)
    {
        _audit = audit;
        _timeProvider = timeProvider;
        _db = db;
        _tenantContext = tenantContext;
        _emailService = emailService;
        _logger = logger;
    }

    // GET /availability?date=2026-05-01&serviceId=...
    [HttpGet("/availability")]
    public async Task<IActionResult> GetAvailability(
        [FromQuery] DateOnly date,
        [FromQuery] Guid serviceId,
        [FromQuery] string tenantSlug)
    {
        var tenant = await ResolveTenantAsync(tenantSlug);
        if (tenant is null)
            return NotFound("Tenant not found");

        var service = await _db.Services
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(s => s.Id == serviceId && s.TenantId == tenant.Id && s.IsActive);

        if (service == null)
            return NotFound("Service not found");

        // Deterministic order: when two bays offer the same candidate start, the
        // dedup below keeps whichever bay is iterated first — without an explicit
        // order that "first" was DB-dependent and effectively random.
        var bays = await _db.Bays
            .IgnoreQueryFilters()
            .Where(b => b.IsActive && b.TenantId == tenant.Id)
            .OrderBy(b => b.Name)
            .ToListAsync();

        // Opening/closing are Belgrade wall-clock hours of that weekday, converted to
        // true UTC instants — dayStart/dayEnd/slotStart must live in the same
        // real-timeline space as Reservation.StartsAt (a genuine UTC instant, see
        // WalkInDialog.tsx's .toISOString()), otherwise the free-window check below
        // compares two clocks running up to 2 hours apart.
        if (await OpenIntervalAsync(tenant, date) is not var (dayStart, dayEnd))
            return Ok(Array.Empty<object>());

        // Customer must book at least MinimumBookingNotice ahead. "Today" is a local-calendar
        // question (does the requested date match Belgrade's current date), so
        // todayBelgrade stays in local space. The cutoff instant itself now lives in
        // true UTC — same space as dayStart/slotStart above — so no zone conversion
        // is needed for the comparison itself.
        var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
        var nowBelgrade = TimeZoneInfo.ConvertTimeFromUtc(nowUtc, BelgradeTimeZone);
        var todayBelgrade = DateOnly.FromDateTime(nowBelgrade);
        DateTime? earliestBookable = date == todayBelgrade ? nowUtc.Add(MinimumBookingNotice) : null;

        // Widened by SlotBufferMinutes on both ends versus the raw [dayStart, dayEnd]
        // overlap: a reservation ending exactly at dayStart still has an inflated end
        // (dayStart + buffer) that must block the first slot of the day, and
        // symmetrically a reservation starting exactly at dayEnd has an inflated start
        // that must block the last slot. The plain overlap condition misses both.
        var existingReservations = await _db.Reservations
            .IgnoreQueryFilters()
            .Where(r => r.TenantId == tenant.Id &&
                        r.StartsAt < dayEnd.AddMinutes(SlotBufferMinutes) &&
                        r.EndsAt > dayStart.AddMinutes(-SlotBufferMinutes) &&
                        r.Status != ReservationStatus.Cancelled &&
                        r.Status != ReservationStatus.NoShow)
            .ToListAsync();

        var occupied = existingReservations
            .Select(r => (r.BayId, Start: r.StartsAt, End: r.EndsAt))
            .Concat(await RunningWashIntervalsAsync(tenant.Id, nowUtc))
            .ToList();

        // Per-bay free windows, not one global 08:00-anchored grid: each bay's
        // occupied intervals are inflated ±SlotBufferMinutes, clamped to the day,
        // merged, and complemented — so a bay that frees up mid-morning is offered
        // from the moment it's actually free, not from wherever a single shared grid
        // next happens to land.
        var candidatesByStart = new SortedDictionary<DateTime, (Guid BayId, string BayName, DateTime EndsAt)>();
        foreach (var bay in bays)
        {
            var freeWindows = BuildFreeWindowsForBay(bay.Id, occupied, dayStart, dayEnd);
            freeWindows = ApplyCutoff(freeWindows, earliestBookable);

            foreach (var window in freeWindows)
            {
                foreach (var candidate in GenerateCandidates(window, service.DurationMinutes))
                {
                    // The customer picks a time, not a bay — only one bay is shown
                    // per start. First bay (in the deterministic Name order above)
                    // to reach a given start wins; later bays offering the same
                    // start are dropped.
                    if (!candidatesByStart.ContainsKey(candidate.Start))
                        candidatesByStart[candidate.Start] = (bay.Id, bay.Name, candidate.End);
                }
            }
        }

        var slots = candidatesByStart.Select(kv => new
        {
            bayId = kv.Value.BayId,
            bayName = kv.Value.BayName,
            startsAt = kv.Key,
            endsAt = kv.Value.EndsAt
        });

        return Ok(slots);
    }

    // Occupied intervals for this bay, inflated ±SlotBufferMinutes, clamped to
    // [dayStart, dayEnd], merged where touching/overlapping, then complemented —
    // the gaps between (and before the first / after the last) merged block are
    // this bay's free windows for the day. A bay with no reservations returns the
    // whole day as one window; a bay booked solid all day returns no windows.
    private static List<(DateTime Start, DateTime End)> BuildFreeWindowsForBay(
        Guid bayId,
        List<(Guid BayId, DateTime Start, DateTime End)> occupied,
        DateTime dayStart,
        DateTime dayEnd)
    {
        var blocked = new List<(DateTime Start, DateTime End)>();
        foreach (var taken in occupied)
        {
            if (taken.BayId != bayId) continue;

            var inflatedStart = taken.Start.AddMinutes(-SlotBufferMinutes);
            var inflatedEnd = taken.End.AddMinutes(SlotBufferMinutes);
            var clampedStart = inflatedStart < dayStart ? dayStart : inflatedStart;
            var clampedEnd = inflatedEnd > dayEnd ? dayEnd : inflatedEnd;

            // Drops entirely if clamping collapses it to zero/negative width — e.g.
            // an interval whose inflated form never actually touches the day.
            if (clampedStart < clampedEnd)
                blocked.Add((clampedStart, clampedEnd));
        }

        blocked.Sort((a, b) => a.Start.CompareTo(b.Start));

        var merged = new List<(DateTime Start, DateTime End)>();
        foreach (var interval in blocked)
        {
            if (merged.Count > 0 && interval.Start <= merged[^1].End)
            {
                var last = merged[^1];
                merged[^1] = (last.Start, interval.End > last.End ? interval.End : last.End);
            }
            else
            {
                merged.Add(interval);
            }
        }

        var windows = new List<(DateTime Start, DateTime End)>();
        var cursor = dayStart;
        foreach (var block in merged)
        {
            if (cursor < block.Start)
                windows.Add((cursor, block.Start));
            if (block.End > cursor)
                cursor = block.End;
        }
        if (cursor < dayEnd)
            windows.Add((cursor, dayEnd));

        return windows;
    }

    // When the tenant is open on that date, null when closed. Public callers only:
    // the tenant was resolved by slug.
    private async Task<(DateTime Start, DateTime End)?> OpenIntervalAsync(Tenant tenant, DateOnly date)
    {
        var day = OpeningHours.DayOf(date);
        var row = await _db.TenantOpeningHours
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(h => h.TenantId == tenant.Id && h.Day == day);
        if (row is null && (tenant.OpeningTime is null || tenant.ClosingTime is null))
            _logger.LogWarning("Tenant {TenantId} has no OpeningTime/ClosingTime — falling back to 08:00/18:00", tenant.Id);

        var (opensAt, closesAt) = OpeningHours.Of(tenant, row);
        return OpeningHours.ToUtc(date, opensAt, closesAt);
    }

    // Where washes in progress keep their bays (ADR-032): from the start for as long
    // as the base service and the extras take. A wash past that time (running late or
    // forgotten) blocks only up to now. Public callers only, filtered by the tenant.
    private async Task<List<(Guid BayId, DateTime Start, DateTime End)>> RunningWashIntervalsAsync(
        Guid tenantId, DateTime nowUtc)
    {
        var washes = await _db.Washes
            .IgnoreQueryFilters()
            .Where(w => w.TenantId == tenantId && w.CompletedAt == null && w.VoidedAt == null)
            .Select(w => new
            {
                w.BayId,
                w.StartedAt,
                Minutes = w.Service.DurationMinutes + w.Extras.Sum(e => e.Service.DurationMinutes),
            })
            .ToListAsync();

        return washes
            .Select(w =>
            {
                var plannedEnd = w.StartedAt.AddMinutes(w.Minutes);
                return (w.BayId, Start: w.StartedAt, End: plannedEnd > nowUtc ? plannedEnd : nowUtc);
            })
            .ToList();
    }

    // Online booking only: not too soon, the whole service inside the opening hours of
    // its Belgrade day, and no wash in progress on the bay. No buffer, as for reservations.
    private async Task<bool> IsOpenForOnlineBookingAsync(Guid tenantId, Guid bayId, DateTime startsAt, DateTime endsAt)
    {
        var tenant = await _db.Tenants.IgnoreQueryFilters().FirstOrDefaultAsync(t => t.Id == tenantId);
        if (tenant is null) return false;

        var now = _timeProvider.GetUtcNow().UtcDateTime;
        if (startsAt < now + MinimumBookingNotice - BookingFormTolerance) return false;

        if (await OpenIntervalAsync(tenant, BelgradeDate(startsAt)) is not var (opens, closes)
            || startsAt < opens || endsAt > closes)
            return false;

        var washes = await RunningWashIntervalsAsync(tenantId, now);
        return !washes.Any(w => w.BayId == bayId && w.Start < endsAt && w.End > startsAt);
    }

    private static DateOnly BelgradeDate(DateTime utc) =>
        DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(
            DateTime.SpecifyKind(utc, DateTimeKind.Utc), BelgradeTimeZone));

    // Clamps each window's START (not the generated candidates) to the 30-min
    // cutoff — this must happen before candidate generation, not as a filter on
    // already-generated candidates. Filtering afterward would keep the window's
    // original start as the grid's anchor, reproducing the exact anchoring bug
    // this whole rework fixes, just one level down: a bay free since 08:00 with
    // "now" at 09:00 (cutoff 09:30) would still grid 08:00/09:15/10:30/... from
    // the old anchor and filter down to only 10:30, even though the bay has been
    // genuinely free since 09:30. Clamping the window's start first makes 09:30
    // (rounded) the new anchor instead.
    private static List<(DateTime Start, DateTime End)> ApplyCutoff(
        List<(DateTime Start, DateTime End)> windows,
        DateTime? earliestBookable)
    {
        if (earliestBookable is null)
            return windows;

        var result = new List<(DateTime Start, DateTime End)>();
        foreach (var window in windows)
        {
            var effectiveStart = window.Start > earliestBookable.Value ? window.Start : earliestBookable.Value;
            if (effectiveStart < window.End)
                result.Add((effectiveStart, window.End));
            // else: the whole window is already in the past — dropped entirely.
        }
        return result;
    }

    // Candidate starts inside one (already cutoff-clamped) free window. The buffer
    // is already baked into the window via BuildFreeWindowsForBay's inflation, so
    // "fits in the window" is the only check needed here — it is NOT added again.
    private static List<(DateTime Start, DateTime End)> GenerateCandidates(
        (DateTime Start, DateTime End) window,
        int durationMinutes)
    {
        var candidates = new List<(DateTime Start, DateTime End)>();
        var start = RoundUpTo5Minutes(window.Start);
        var step = durationMinutes + SlotBufferMinutes;

        while (start.AddMinutes(durationMinutes) <= window.End)
        {
            candidates.Add((start, start.AddMinutes(durationMinutes)));
            start = start.AddMinutes(step);
        }

        return candidates;
    }

    // Rounds up to the next 5-minute boundary, never down/backward — rounding
    // backward would land inside the buffer the candidate is supposed to respect.
    // Returns the same instant unchanged if it's already exactly on a 5-minute
    // boundary with zero seconds/milliseconds. Kind is preserved explicitly since
    // this always operates on true-UTC instants (dayStart or earliestBookable).
    private static DateTime RoundUpTo5Minutes(DateTime dt)
    {
        var flooredToMinute = new DateTime(dt.Year, dt.Month, dt.Day, dt.Hour, dt.Minute, 0, 0, dt.Kind);
        var alreadyOnBoundary = dt.Second == 0 && dt.Millisecond == 0 && flooredToMinute.Minute % 5 == 0;
        if (alreadyOnBoundary)
            return flooredToMinute;

        var remainder = flooredToMinute.Minute % 5;
        var minutesToNextBoundary = remainder == 0 ? 5 : 5 - remainder;
        return flooredToMinute.AddMinutes(minutesToNextBoundary);
    }

    // System.Text.Json tags "...Z" as Utc and "...+01:00" as Local (already shifted
    // into the server's zone, so ToUniversalTime is exact). A value with no zone at
    // all is Unspecified and genuinely ambiguous — rejected rather than guessed.
    private static bool TryNormalizeToUtc(DateTime value, out DateTime utc)
    {
        switch (value.Kind)
        {
            case DateTimeKind.Utc:
                utc = value;
                return true;
            case DateTimeKind.Local:
                utc = value.ToUniversalTime();
                return true;
            default:
                utc = default;
                return false;
        }
    }

    private static bool LooksLikeLink(string value) =>
        LinkParts.Any(part => value.Contains(part, StringComparison.OrdinalIgnoreCase))
        || DomainEnding().IsMatch(value);

    // A dot followed at once by two letters, as in "evil.com".
    [GeneratedRegex(@"\.\p{L}{2,}")]
    private static partial Regex DomainEnding();

    // POST /reservations — public, guest/customer booking
    [HttpPost]
    [AllowAnonymous]
    [EnableRateLimiting(RateLimitingExtensions.PublicReservationsPolicy)]
    [RequestSizeLimit(BookingBodyLimit)]
    public async Task<IActionResult> Create([FromBody] CreateReservationRequest request)
    {
        var tenant = await ResolveTenantAsync(request.TenantSlug);
        if (tenant is null)
            return NotFound("Tenant not found");

        if (!TryNormalizeToUtc(request.StartsAt, out var startsAtUtc))
            return BadRequest("startsAt must include a timezone offset (e.g. \"2026-12-15T08:00:00Z\")");

        // Also for a known phone number: the email greets the name sent here.
        if (LooksLikeLink(request.CustomerName))
            return BadRequest(new { error = LinkInNameError });

        var plateNumber = string.IsNullOrWhiteSpace(request.PlateNumber)
            ? null
            : request.PlateNumber.Trim().ToUpperInvariant();

        if (plateNumber is not null && LooksLikeLink(plateNumber))
            return BadRequest(new { error = LinkInPlateError });

        // Only here: staff book a phone customer for any date.
        var today = BelgradeDate(_timeProvider.GetUtcNow().UtcDateTime);
        if (BelgradeDate(startsAtUtc) > today.AddDays(MaximumBookingDaysAhead))
            return BadRequest(new { error = TooFarAheadError });

        var result = await CreateReservationCoreAsync(
            tenantId: tenant.Id,
            serviceId: request.ServiceId,
            bayId: request.BayId,
            startsAt: startsAtUtc,
            plateNumber: plateNumber,
            customerName: request.CustomerName,
            customerPhone: request.CustomerPhone,
            customerEmail: request.CustomerEmail,
            notes: request.Notes,
            status: ReservationStatus.Confirmed,
            createdBy: ReservationCreatedBy.Customer);

        return ToCreateReservationResponse(result);
    }

    // POST /reservations/walk-in — authorized, worker/owner terminal
    [HttpPost("walk-in")]
    [Authorize(Roles = "Worker,Owner")]
    [RequestSizeLimit(BookingBodyLimit)]
    public async Task<IActionResult> CreateWalkIn([FromBody] WalkInRequest request)
    {
        var tenantId = _tenantContext.TenantId;
        if (tenantId is null) return Unauthorized();

        if (!TryNormalizeToUtc(request.StartsAt, out var startsAtUtc))
            return BadRequest("startsAt must include a timezone offset (e.g. \"2026-12-15T08:00:00Z\")");

        var result = await CreateReservationCoreAsync(
            tenantId: tenantId.Value,
            serviceId: request.ServiceId,
            bayId: request.BayId,
            startsAt: startsAtUtc,
            plateNumber: null,
            customerName: request.CustomerName,
            customerPhone: request.CustomerPhone,
            customerEmail: request.CustomerEmail,
            notes: request.Notes,
            status: ReservationStatus.Confirmed,
            createdBy: ReservationCreatedBy.Worker);

        return ToCreateReservationResponse(result);
    }

    private enum CreateReservationOutcome { Created, ServiceNotFound, BayNotFound, SlotTaken }

    private sealed record CreateReservationResult(
        CreateReservationOutcome Outcome,
        Reservation? Reservation = null,
        bool EmailSent = false);

    // One place that maps a creation outcome to HTTP. Reservation is non-null for
    // Created by construction in CreateReservationCoreAsync, hence the `!`.
    private IActionResult ToCreateReservationResponse(CreateReservationResult result) => result.Outcome switch
    {
        CreateReservationOutcome.ServiceNotFound => NotFound("Service not found"),
        CreateReservationOutcome.BayNotFound => NotFound("Bay not found"),
        CreateReservationOutcome.SlotTaken => Conflict("The selected time slot is no longer available"),
        CreateReservationOutcome.Created => StatusCode(201, new { id = result.Reservation!.Id, status = (int)result.Reservation.Status, emailSent = result.EmailSent }),
        _ => throw new InvalidOperationException($"Unhandled outcome {result.Outcome}"),
    };

    private async Task<CreateReservationResult> CreateReservationCoreAsync(
        Guid tenantId,
        Guid serviceId,
        Guid bayId,
        DateTime startsAt,
        string? plateNumber,
        string customerName,
        string customerPhone,
        string? customerEmail,
        string? notes,
        ReservationStatus status,
        ReservationCreatedBy createdBy)
    {
        var service = await _db.Services
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(s => s.Id == serviceId && s.TenantId == tenantId && s.IsActive);
        if (service == null) return new CreateReservationResult(CreateReservationOutcome.ServiceNotFound);

        // Disposing without Commit (every early return below) rolls back and
        // releases the bay lock. Read Committed is enough: each statement gets a
        // fresh snapshot, so the overlap check, run after the lock is granted, sees
        // whatever the previous lock holder committed. The app has no retrying
        // execution strategy, so a manual transaction is allowed.
        await using var transaction = await _db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        // FOR UPDATE on the bay row serializes creation per bay: without it two
        // requests can both pass the overlap check before either has inserted.
        // Not composed with LINQ, so EF sends the statement exactly as written.
        var lockedBays = await _db.Bays
            .FromSqlInterpolated(
                $"""SELECT * FROM "Bays" WHERE "Id" = {bayId} AND "TenantId" = {tenantId} FOR UPDATE""")
            .IgnoreQueryFilters()
            .ToListAsync();
        if (lockedBays.SingleOrDefault() is not { IsActive: true })
            return new CreateReservationResult(CreateReservationOutcome.BayNotFound);

        var endsAt = startsAt.AddMinutes(service.DurationMinutes);

        // A worker may book a phone customer outside these limits.
        if (createdBy == ReservationCreatedBy.Customer
            && !await IsOpenForOnlineBookingAsync(tenantId, bayId, startsAt, endsAt))
            return new CreateReservationResult(CreateReservationOutcome.SlotTaken);

        var conflict = await _db.Reservations
            .IgnoreQueryFilters()
            .AnyAsync(r =>
                r.BayId == bayId &&
                r.Status != ReservationStatus.Cancelled &&
                r.Status != ReservationStatus.NoShow &&
                r.StartsAt < endsAt &&
                r.EndsAt > startsAt);
        if (conflict) return new CreateReservationResult(CreateReservationOutcome.SlotTaken);

        var customer = await _db.Customers
            .IgnoreQueryFilters()
            .Where(c => c.Phone == customerPhone && c.TenantId == tenantId)
            .FirstOrDefaultAsync();

        if (customer is null)
        {
            customer = new Customer
            {
                Id = Guid.NewGuid(),
                TenantId = tenantId,
                Name = customerName,
                Phone = customerPhone,
                Email = customerEmail
            };
            _db.Customers.Add(customer);
        }

        var reservation = new Reservation
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            BayId = bayId,
            ServiceId = serviceId,
            Customer = customer,
            StartsAt = startsAt,
            EndsAt = endsAt,
            Status = status,
            PlateNumber = plateNumber,
            Notes = notes,
            CreatedBy = createdBy,
        };

        _db.Reservations.Add(reservation);
        await _db.SaveChangesAsync();
        // Commit before the email: it must never go out for a rolled back
        // reservation, and the bay lock must not be held during an external call.
        await transaction.CommitAsync();

        // A phone booking may have no address: nothing to send.
        if (customerEmail is null)
            return new CreateReservationResult(CreateReservationOutcome.Created, reservation);

        var emailSent = false;
        try
        {
            // startsAt is a genuine UTC instant (see the GetAvailability comment on
            // dayStart/dayEnd above) but its Kind tag isn't guaranteed to say so —
            // System.Text.Json only sets Kind=Utc for a "...Z" suffixed request body
            // (what every current client sends via .toISOString()); a hypothetical
            // client sending an explicit "+02:00" offset instead would deserialize
            // to Kind=Local, which ConvertTimeFromUtc rejects with ArgumentException.
            // SpecifyKind pins it to Utc regardless of the tag, matching the actual
            // domain invariant, so the conversion below can't throw on Kind alone.
            var startsAtBelgrade = TimeZoneInfo.ConvertTimeFromUtc(
                DateTime.SpecifyKind(startsAt, DateTimeKind.Utc), BelgradeTimeZone);

            // Neither caller (Create, CreateWalkIn) has the full Tenant loaded at
            // this point — Create resolves one via ResolveTenantAsync but only
            // threads tenant.Id through, and CreateWalkIn only ever has the Guid
            // from ITenantContext. Queried here instead of widening either caller's
            // signature, consistent with how Service/Bay/Customer are already
            // fetched locally in this method.
            var tenant = await _db.Tenants
                .IgnoreQueryFilters()
                .FirstOrDefaultAsync(t => t.Id == tenantId);

            emailSent = await _emailService.SendBookingConfirmationAsync(new BookingConfirmationEmail(
                ToEmail: customerEmail,
                CustomerName: customerName,
                ServiceName: service.Name,
                PriceRsd: service.PriceRsd,
                PlateNumber: plateNumber,
                StartsAtBelgrade: startsAtBelgrade,
                TenantName: tenant?.Name ?? "WashBookPro",
                TenantAddress: tenant?.Address,
                TenantPhone: tenant?.Phone));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to send booking confirmation email for reservation {ReservationId}", reservation.Id);
        }

        return new CreateReservationResult(CreateReservationOutcome.Created, reservation, emailSent);
    }

    // GET /reservations
    [HttpGet("/reservations")]
    [Authorize(Roles = "Worker,Owner")]
    public async Task<IActionResult> GetReservations([FromQuery] DateOnly date)
    {
        var dayStart = TimeZoneInfo.ConvertTimeToUtc(date.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified), BelgradeTimeZone);
        var nextDayStart = TimeZoneInfo.ConvertTimeToUtc(date.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified), BelgradeTimeZone);

        var reservations = await _db.Reservations
            .Include(r => r.Bay)
            .Include(r => r.Service)
            .Include(r => r.Customer)
            .Where(r => r.StartsAt >= dayStart && r.StartsAt < nextDayStart)
            .OrderBy(r => r.StartsAt)
            .Select(r => new
            {
                r.Id,
                r.StartsAt,
                r.EndsAt,
                r.Status,
                r.Notes,
                r.CreatedBy,
                r.PlateNumber,
                Bay = new { r.Bay.Id, r.Bay.Name },
                Service = new { r.Service.Id, r.Service.Name, r.Service.DurationMinutes, r.Service.PriceRsd },
                Customer = new { r.Customer.Id, r.Customer.Name, r.Customer.Phone }
            })
            .ToListAsync();

        return Ok(reservations);
    }

    // PATCH /reservations/{id}/status — confirm or cancel only. InProgress and Completed
    // belong to the wash (ADR-032), NoShow has its own endpoint.
    [HttpPatch("/reservations/{id}/status")]
    [Authorize(Roles = "Worker,Owner")]
    public Task<IActionResult> UpdateStatus(Guid id, [FromBody] UpdateStatusRequest request) =>
        request.Status switch
        {
            ReservationStatus.Confirmed => ChangeStatusAsync(id, ReservationStatus.Confirmed, RefuseConfirm),
            ReservationStatus.Cancelled => ChangeStatusAsync(id, ReservationStatus.Cancelled, RefuseCancel),
            // Also undefined values: the serializer accepts any integer for an enum.
            _ => ChangeStatusAsync(id, request.Status, _ => BadRequest(new { error = UnsupportedStatusError })),
        };

    // DELETE /reservations/{id}
    [HttpDelete("/reservations/{id}")]
    [Authorize(Roles = "Worker,Owner")]
    public Task<IActionResult> CancelReservation(Guid id) =>
        ChangeStatusAsync(id, ReservationStatus.Cancelled, RefuseCancel);

    // POST /reservations/{id}/no-show
    [HttpPost("/reservations/{id}/no-show")]
    [Authorize(Roles = "Worker,Owner")]
    public Task<IActionResult> MarkNoShow(Guid id) =>
        ChangeStatusAsync(id, ReservationStatus.NoShow, RefuseNoShow);

    // Locks the reservation, so a wash cannot start from it while its status changes.
    // `refuse` returns the answer when nothing may be written, null to go ahead.
    private async Task<IActionResult> ChangeStatusAsync(
        Guid id, ReservationStatus target, Func<Reservation, IActionResult?> refuse)
    {
        if (_tenantContext.TenantId is not { } tenantId) return Unauthorized();

        await using var transaction = await _db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        var reservation = await _db.LockReservationAsync(id, tenantId);
        if (reservation is null) return NotFound(new { error = NotFoundError });
        if (refuse(reservation) is { } answer) return answer;

        _audit.SetReservationStatus(reservation, target);
        await _db.SaveChangesAsync();
        await transaction.CommitAsync();
        return NoContent();
    }

    // A cancelled or no-show reservation is never revived: its slot may be taken.
    private IActionResult? RefuseConfirm(Reservation reservation) => reservation.Status switch
    {
        ReservationStatus.Pending => null,
        ReservationStatus.Confirmed => NoContent(),
        ReservationStatus.InProgress => Conflict(new { error = InProgressError }),
        ReservationStatus.Completed => BadRequest("Cannot change status of a completed reservation"),
        ReservationStatus.Cancelled => Conflict(new { error = CancelledError }),
        _ => Conflict(new { error = NoShowError }),
    };

    private IActionResult? RefuseCancel(Reservation reservation) => reservation.Status switch
    {
        ReservationStatus.Pending or ReservationStatus.Confirmed => RefusePastDay(reservation),
        ReservationStatus.Cancelled => NoContent(),
        ReservationStatus.InProgress => Conflict(new { error = InProgressError }),
        ReservationStatus.Completed => BadRequest("Cannot cancel a completed reservation"),
        _ => Conflict(new { error = NoShowError }),
    };

    private IActionResult? RefuseNoShow(Reservation reservation) => reservation.Status switch
    {
        ReservationStatus.Pending or ReservationStatus.Confirmed =>
            RefusePastDay(reservation)
            ?? (reservation.StartsAt < _timeProvider.GetUtcNow().UtcDateTime
                ? null
                : Conflict(new { error = NotStartedError })),
        ReservationStatus.NoShow => NoContent(),
        ReservationStatus.InProgress => Conflict(new { error = InProgressError }),
        ReservationStatus.Completed => Conflict(new { error = CompletedError }),
        _ => Conflict(new { error = CancelledError }),
    };

    // From the day after the reservation's Belgrade day, only the owner changes it.
    private IActionResult? RefusePastDay(Reservation reservation) =>
        !User.IsInRole("Owner")
        && BelgradeDate(reservation.StartsAt) < BelgradeDate(_timeProvider.GetUtcNow().UtcDateTime)
            ? Conflict(new { error = PastDayError })
            : null;

    // GET /reservations/stats?date=2026-05-01
    [HttpGet("/reservations/stats")]
    [Authorize(Roles = "Owner")]
    public async Task<IActionResult> GetStats([FromQuery] DateOnly date)
    {
        var tenantId = _tenantContext.TenantId;
        if (tenantId is null) return Unauthorized();

        var dayStart = TimeZoneInfo.ConvertTimeToUtc(date.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified), BelgradeTimeZone);
        var nextDayStart = TimeZoneInfo.ConvertTimeToUtc(date.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified), BelgradeTimeZone);

        var monthFirstDay = new DateOnly(date.Year, date.Month, 1);
        var monthStart = TimeZoneInfo.ConvertTimeToUtc(monthFirstDay.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified), BelgradeTimeZone);
        var nextMonthStart = TimeZoneInfo.ConvertTimeToUtc(monthFirstDay.AddMonths(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified), BelgradeTimeZone);

        var todayReservations = await _db.Reservations
            .Where(r => r.StartsAt >= dayStart && r.StartsAt < nextDayStart)
            .ToListAsync();

        var monthTotal = await _db.Reservations
            .CountAsync(r => r.StartsAt >= monthStart && r.StartsAt < nextMonthStart);

        // Completed work and money come from the washes (ADR-032), by the day of completion.
        var todayWashes = await CompletedWashTotalsAsync(dayStart, nextDayStart);
        var monthWashes = await CompletedWashTotalsAsync(monthStart, nextMonthStart);

        return Ok(new
        {
            today = new
            {
                total = todayReservations.Count,
                completed = todayWashes.Count,
                cancelled = todayReservations.Count(r => r.Status == ReservationStatus.Cancelled),
                pending = todayReservations.Count(r => r.Status == ReservationStatus.Pending),
                revenueRsd = todayWashes.RevenueRsd
            },
            month = new
            {
                total = monthTotal,
                completed = monthWashes.Count,
                revenueRsd = monthWashes.RevenueRsd
            }
        });
    }

    private async Task<(int Count, decimal RevenueRsd)> CompletedWashTotalsAsync(DateTime from, DateTime to)
    {
        var washes = _db.Washes.Where(w => w.VoidedAt == null && w.CompletedAt >= from && w.CompletedAt < to);
        return (await washes.CountAsync(), await washes.SumAsync(w => w.PriceRsd ?? 0));
    }

    // Public callers only. A switched-off wash is answered like an unknown one.
    private async Task<Tenant?> ResolveTenantAsync(string tenantSlug)
    {
        return await _db.Tenants
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(t => t.Slug == tenantSlug && t.IsActive);
    }
}
