using System.Data;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reports.Dtos;
using WashBookPro.Api.Modules.Reports.Entities;
using WashBookPro.Api.Modules.Washes;
using WashBookPro.Api.Modules.Washes.Dtos;
using WashBookPro.Api.Modules.Washes.Entities;

namespace WashBookPro.Api.Modules.Reports;

// What was washed on a day, how much money there should be and whether the drawer
// agrees. A wash belongs to the Belgrade day it was completed; a voided one is in no sum.
[ApiController]
[Route("reports")]
[Authorize(Roles = "Owner")]
public class ReportsController(
    AppDbContext db,
    ITenantContext tenantContext,
    IAuditWriter audit,
    TimeProvider timeProvider) : ControllerBase
{
    private const decimal MaxAmountRsd = 10_000_000;
    private const string AmountError = "Unesite ispravan iznos (od 0 do 10.000.000, najviše dve decimale).";
    private const string NoteTooLongError = "Napomena može imati najviše 500 znakova.";
    private const string FutureDateError = "Kasa ne može da se unese za budući datum.";

    [HttpGet("daily")]
    public async Task<IActionResult> GetDaily([FromQuery] string? date)
    {
        // A token of a tenant that does not exist gets no report, not an empty one.
        if (tenantContext.TenantId is not { } tenantId
            || !await db.Tenants.AnyAsync(t => t.Id == tenantId))
            return Unauthorized();
        if (!BelgradeDay.TryParse(date, out var day)) return BadRequest(new { error = BelgradeDay.DateError });

        var (start, end) = BelgradeDay.Bounds(day);

        // Sums, cash and flags are of one moment: what the tablet saves meanwhile is left
        // for the next read. Nothing is written, so the transaction cannot fail on it.
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        await db.Database.ExecuteSqlRawAsync("SET TRANSACTION READ ONLY");

        // One list for every sum, so they cannot disagree.
        var washes = await db.Washes
            .Where(w => w.VoidedAt == null && w.CompletedAt >= start && w.CompletedAt < end)
            .Select(w => new
            {
                Worker = new NamedRef(w.CompletedBy!.Id, w.CompletedBy.Name),
                Service = new NamedRef(w.Service.Id, w.Service.Name),
                w.ListPriceRsd,
                Price = w.PriceRsd ?? 0,
                w.PaymentMethod,
                Extras = w.Extras
                    .Select(e => new { Service = new NamedRef(e.Service.Id, e.Service.Name), e.PriceRsd })
                    .ToList(),
            })
            .ToListAsync();

        var inProgress = await db.Washes.CountAsync(
            w => w.CompletedAt == null && w.VoidedAt == null && w.StartedAt < end);

        // By the day the wash would have counted on: completed, or else started.
        var voided = await db.Washes.CountAsync(w => w.VoidedAt != null
            && (w.CompletedAt ?? w.StartedAt) >= start && (w.CompletedAt ?? w.StartedAt) < end);

        var cashRsd = washes.Where(w => w.PaymentMethod == PaymentMethod.Cash).Sum(w => w.Price);
        var cardRsd = washes.Where(w => w.PaymentMethod == PaymentMethod.Card).Sum(w => w.Price);

        var totals = new DailyTotals(
            washes.Count,
            washes.Sum(w => w.ListPriceRsd),
            washes.Sum(w => w.Price),
            washes.Sum(w => Math.Max(0, w.ListPriceRsd - w.Price)),
            cashRsd,
            cardRsd,
            inProgress,
            voided);

        var byWorker = washes
            .GroupBy(w => w.Worker)
            .Select(g => new WorkerTotals(
                g.Key,
                g.Count(),
                g.Sum(w => w.Price),
                g.Where(w => w.PaymentMethod == PaymentMethod.Cash).Sum(w => w.Price),
                g.Where(w => w.PaymentMethod == PaymentMethod.Card).Sum(w => w.Price)))
            .OrderByDescending(w => w.RevenueRsd)
            .ThenBy(w => w.Worker.Name)
            .ThenBy(w => w.Worker.Id)
            .ToList();

        // The base service costs what is left of the list price after the extras.
        var byService = washes
            .SelectMany(w => w.Extras
                .Select(e => (e.Service, Price: e.PriceRsd))
                .Prepend((w.Service, Price: w.ListPriceRsd - w.Extras.Sum(e => e.PriceRsd))))
            .GroupBy(x => x.Service)
            .Select(g => new ServiceTotals(g.Key, g.Count(), g.Sum(x => x.Price)))
            .OrderByDescending(s => s.ListRsd)
            .ThenBy(s => s.Service.Name)
            .ThenBy(s => s.Service.Id)
            .ToList();

        var count = await db.CashCounts.AsNoTracking().FirstOrDefaultAsync(c => c.Date == day);

        var suggestedOpening = await db.CashCounts
            .Where(c => c.Date < day)
            .OrderByDescending(c => c.Date)
            .Select(c => (decimal?)c.OpeningCashRsd)
            .FirstOrDefaultAsync() ?? 0;

        return Ok(new DailyReportResponse(
            day,
            totals,
            byWorker,
            byService,
            count is null ? null : ToResponse(count, cashRsd, cardRsd),
            suggestedOpening,
            await DailyAttention.BuildAsync(db, start, end, timeProvider.GetUtcNow().UtcDateTime)));
    }

    [HttpPut("daily/{date}/cash")]
    public async Task<IActionResult> SaveCash(string date, [FromBody] SaveCashCountRequest req)
    {
        if (tenantContext.TenantId is not { } tenantId
            || !Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId))
            return Unauthorized();

        if (!BelgradeDay.TryParse(date, out var day)) return BadRequest(new { error = BelgradeDay.DateError });
        var now = timeProvider.GetUtcNow().UtcDateTime;
        if (day > BelgradeDay.DateOf(now)) return BadRequest(new { error = FutureDateError });

        if (req.OpeningCashRsd is not { } opening || !IsValidAmount(opening)
            || req.CountedCashRsd is not { } counted || !IsValidAmount(counted)
            || (req.PosCardRsd is { } sent && !IsValidAmount(sent)))
            return BadRequest(new { error = AmountError });
        var note = string.IsNullOrWhiteSpace(req.Note) ? null : req.Note.Trim();
        if (note?.Length > CashCount.NoteMaxLength) return BadRequest(new { error = NoteTooLongError });

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        // Serializes saves per tenant: a parallel first save waits here and then finds
        // the row below, instead of failing on the unique index.
        var tenant = await db.Database
            .SqlQuery<Guid>($"""SELECT "Id" AS "Value" FROM "Tenants" WHERE "Id" = {tenantId} FOR NO KEY UPDATE""")
            .ToListAsync();
        if (tenant.Count == 0) return Unauthorized();

        var count = await db.CashCounts.FirstOrDefaultAsync(c => c.TenantId == tenantId && c.Date == day);
        var oldValue = count is null ? null : AuditValue(count);
        if (count is null)
        {
            count = new CashCount { Id = Guid.NewGuid(), TenantId = tenantId, Date = day };
            db.CashCounts.Add(count);
        }

        count.OpeningCashRsd = opening;
        count.CountedCashRsd = counted;
        count.PosCardRsd = req.PosCardRsd;
        count.Note = note;
        // Postgres keeps microseconds: the answer holds what a later read returns.
        count.SavedAt = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond));
        count.SavedByUserId = userId;

        audit.Add(nameof(CashCount), count.Id, "cash.saved", oldValue, AuditValue(count));

        await db.SaveChangesAsync();
        await transaction.CommitAsync();

        var (start, end) = BelgradeDay.Bounds(day);
        var paid = await db.Washes
            .Where(w => w.VoidedAt == null && w.CompletedAt >= start && w.CompletedAt < end)
            .GroupBy(w => w.PaymentMethod)
            .Select(g => new { Method = g.Key, Sum = g.Sum(w => w.PriceRsd ?? 0) })
            .ToListAsync();

        return Ok(ToResponse(
            count,
            paid.Where(p => p.Method == PaymentMethod.Cash).Sum(p => p.Sum),
            paid.Where(p => p.Method == PaymentMethod.Card).Sum(p => p.Sum)));
    }

    private static object AuditValue(CashCount c) => new
    {
        c.Date,
        c.OpeningCashRsd,
        c.CountedCashRsd,
        c.PosCardRsd,
        c.Note,
    };

    private static CashCountResponse ToResponse(CashCount c, decimal cashRsd, decimal cardRsd)
    {
        var expected = c.OpeningCashRsd + cashRsd;
        return new CashCountResponse(
            c.OpeningCashRsd,
            c.CountedCashRsd,
            c.PosCardRsd,
            c.Note,
            c.SavedAt,
            expected,
            c.CountedCashRsd - expected,
            c.PosCardRsd - cardRsd);
    }

    private static bool IsValidAmount(decimal amount) =>
        amount >= 0 && amount <= MaxAmountRsd && decimal.Round(amount, 2) == amount;
}
