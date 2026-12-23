using System.Data;
using System.Globalization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Modules.Washes;

namespace WashBookPro.Api.Modules.Tenants;

[ApiController]
public class TenantsController(AppDbContext db, ITenantContext tenantContext, IAuditWriter audit) : ControllerBase
{
    private const string AllDaysError = "Pošaljite svih sedam dana, svaki tačno jednom.";
    private const string BothTimesError = "Unesite i početak i kraj radnog vremena, ili nijedno za neradan dan.";
    private const string TimeFormatError = "Vreme unesite u formatu HH:mm, na svakih pet minuta.";
    private const string TimeOrderError = "Početak radnog vremena mora biti pre kraja.";

    [HttpGet("/tenants")]
    public async Task<IActionResult> GetTenants()
    {
        var tenants = await db.Tenants
            .IgnoreQueryFilters()
            .Where(t => t.IsActive)
            .OrderBy(t => t.Name)
            .Select(t => new { t.Id, t.Name, t.Slug })
            .ToListAsync();

        return Ok(tenants);
    }

    [HttpGet("/tenants/by-slug/{slug}")]
    public async Task<IActionResult> GetTenantBySlug(string slug)
    {
        var tenant = await db.Tenants
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(t => t.Slug.ToLower() == slug.ToLower() && t.IsActive);

        if (tenant is null)
            return NotFound();

        var hours = await db.TenantOpeningHours
            .IgnoreQueryFilters()
            .Where(h => h.TenantId == tenant.Id)
            .ToListAsync();

        // The version only: the image has its own endpoint.
        var logoVersion = await db.TenantLogos
            .IgnoreQueryFilters()
            .Where(l => l.TenantId == tenant.Id)
            .Select(l => l.Version)
            .FirstOrDefaultAsync();

        return Ok(new
        {
            tenant.Id,
            tenant.Name,
            tenant.Slug,
            tenant.Address,
            tenant.Phone,
            OpeningTime = tenant.OpeningTime?.ToString("HH:mm", CultureInfo.InvariantCulture),
            ClosingTime = tenant.ClosingTime?.ToString("HH:mm", CultureInfo.InvariantCulture),
            OpeningHours = OpeningHours.Week(tenant, hours),
            tenant.BrandColor,
            LogoVersion = logoVersion,
        });
    }

    [HttpGet("/tenant/opening-hours")]
    [Authorize(Roles = "Owner")]
    public async Task<IActionResult> GetOpeningHours()
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();

        var tenant = await db.Tenants.FirstOrDefaultAsync(t => t.Id == tenantId);
        if (tenant is null) return Unauthorized();

        var hours = await db.TenantOpeningHours.Where(h => h.TenantId == tenantId).ToListAsync();

        return Ok(OpeningHours.Week(tenant, hours));
    }

    // Replaces the whole week.
    [HttpPut("/tenant/opening-hours")]
    [Authorize(Roles = "Owner")]
    public async Task<IActionResult> SetOpeningHours([FromBody] List<OpeningHoursItem?> week)
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();

        if (week.Count != 7
            || week.Any(i => i is null || i.Day is < 1 or > 7)
            || week.Select(i => i!.Day).Distinct().Count() != 7)
            return BadRequest(new { error = AllDaysError });

        var parsed = new List<(int Day, TimeOnly? OpensAt, TimeOnly? ClosesAt)>();
        foreach (var item in week.OfType<OpeningHoursItem>())
        {
            if (item.OpensAt is null && item.ClosesAt is null)
            {
                parsed.Add((item.Day, null, null));
                continue;
            }

            if (item.OpensAt is null || item.ClosesAt is null) return BadRequest(new { error = BothTimesError });
            if (!TryParseTime(item.OpensAt, out var opens) || !TryParseTime(item.ClosesAt, out var closes))
                return BadRequest(new { error = TimeFormatError });
            if (opens >= closes) return BadRequest(new { error = TimeOrderError });
            parsed.Add((item.Day, opens, closes));
        }

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        if (await db.LockTenantAsync(tenantId) is not { } tenant) return Unauthorized();

        var rows = await db.TenantOpeningHours.Where(h => h.TenantId == tenantId).ToListAsync();
        var before = OpeningHours.Week(tenant, rows);
        foreach (var (day, opensAt, closesAt) in parsed)
        {
            var row = rows.FirstOrDefault(r => r.Day == day);
            if (row is null)
            {
                row = new TenantOpeningHours { Id = Guid.NewGuid(), TenantId = tenantId, Day = day };
                db.TenantOpeningHours.Add(row);
                rows.Add(row);
            }

            row.OpensAt = opensAt;
            row.ClosesAt = closesAt;
        }

        var after = OpeningHours.Week(tenant, rows);
        if (!before.SequenceEqual(after))
            audit.Add(nameof(Tenant), tenantId, "tenant.opening_hours",
                new { openingHours = before }, new { openingHours = after }, asAccount: true);

        await db.SaveChangesAsync();
        await transaction.CommitAsync();

        return Ok(after);
    }

    private static bool TryParseTime(string value, out TimeOnly time) =>
        TimeOnly.TryParseExact(value, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out time)
        && time.Minute % 5 == 0;
}
