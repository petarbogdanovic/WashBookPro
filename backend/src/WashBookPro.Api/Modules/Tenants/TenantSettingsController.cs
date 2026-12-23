using System.Data;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Net.Http.Headers;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Modules.Washes;

namespace WashBookPro.Api.Modules.Tenants;

public sealed record TenantSettingsRequest(string? Name, string? Address, string? Phone, string? BrandColor);

public sealed record TenantSettingsResponse(
    string Name, string Slug, string? Address, string? Phone, string? BrandColor, string? LogoVersion);

// The wash's own data and branding. The slug is not editable: it is in printed links.
[ApiController]
public partial class TenantSettingsController(AppDbContext db, ITenantContext tenantContext, IAuditWriter audit)
    : ControllerBase
{
    private const int NameMinLength = 2;
    private const int NameMaxLength = 100;
    private const int AddressMaxLength = 200;
    private const int PhoneMaxLength = 32;

    private const string ControlCharacterError = "Naziv, adresa i telefon ne smeju da sadrže kontrolne znakove.";
    private const string NameError = "Naziv mora imati od 2 do 100 znakova.";
    private const string AddressError = "Adresa može imati najviše 200 znakova.";
    private const string PhoneError = "Telefon može imati najviše 32 znaka.";
    private const string ColorError = "Boju unesite u obliku #RRGGBB.";
    private const string LogoTypeError = "Logo mora biti PNG, JPEG ili WebP slika.";
    private const string LogoSizeError = "Logo može imati najviše 200 KB.";

    [HttpGet("/tenant/settings")]
    [Authorize(Roles = "Owner")]
    public async Task<IActionResult> Get()
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();

        var tenant = await db.Tenants.FirstOrDefaultAsync(t => t.Id == tenantId);
        if (tenant is null) return Unauthorized();

        var logoVersion = await db.TenantLogos
            .Where(l => l.TenantId == tenantId)
            .Select(l => l.Version)
            .FirstOrDefaultAsync();

        return Ok(Settings(tenant, logoVersion));
    }

    [HttpPut("/tenant/settings")]
    [Authorize(Roles = "Owner")]
    public async Task<IActionResult> Save([FromBody] TenantSettingsRequest request)
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();

        if (new[] { request.Name, request.Address, request.Phone }.Any(v => v?.Any(char.IsControl) == true))
            return Error(ControlCharacterError);

        var name = request.Name?.Trim() ?? string.Empty;
        var address = TrimToNull(request.Address);
        var phone = TrimToNull(request.Phone);
        var brandColor = string.IsNullOrEmpty(request.BrandColor) ? null : request.BrandColor;

        if (name.Length is < NameMinLength or > NameMaxLength) return Error(NameError);
        if (address?.Length > AddressMaxLength) return Error(AddressError);
        if (phone?.Length > PhoneMaxLength) return Error(PhoneError);
        if (brandColor is not null && !HexColor().IsMatch(brandColor)) return Error(ColorError);

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);
        if (await db.LockTenantAsync(tenantId) is not { } tenant) return Unauthorized();

        if (name != tenant.Name)
            Audit(tenantId, "tenant.name", new { name = tenant.Name }, new { name });
        if (address != tenant.Address)
            Audit(tenantId, "tenant.address", new { address = tenant.Address }, new { address });
        // The number itself stays out: no audit column holds a phone number.
        if (phone != tenant.Phone)
            Audit(tenantId, "tenant.phone", null, new { phoneChanged = true });
        if (brandColor != tenant.BrandColor)
            Audit(tenantId, "tenant.brand_color", new { brandColor = tenant.BrandColor }, new { brandColor });

        (tenant.Name, tenant.Address, tenant.Phone, tenant.BrandColor) = (name, address, phone, brandColor);
        await db.SaveChangesAsync();

        var logoVersion = await db.TenantLogos
            .Where(l => l.TenantId == tenantId)
            .Select(l => l.Version)
            .FirstOrDefaultAsync();
        await transaction.CommitAsync();

        return Ok(Settings(tenant, logoVersion));
    }

    // The raw image as the body. It is read here, so that the limit holds also for a
    // request that does not announce its length.
    [HttpPut("/tenant/logo")]
    [Authorize(Roles = "Owner")]
    public async Task<IActionResult> SaveLogo()
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();
        if (Request.ContentLength > LogoImage.MaxBytes) return TooLarge();

        // One byte more than allowed tells a larger body from a full one.
        var buffer = new byte[LogoImage.MaxBytes + 1];
        var length = await Request.Body.ReadAtLeastAsync(
            buffer, buffer.Length, throwOnEndOfStream: false, HttpContext.RequestAborted);
        if (length > LogoImage.MaxBytes) return TooLarge();

        var data = buffer[..length];
        var type = LogoImage.TypeOf(data);
        if (type is null
            || !MediaTypeHeaderValue.TryParse(Request.ContentType, out var declared)
            || !declared.MediaType.Equals(type, StringComparison.OrdinalIgnoreCase))
            return Error(LogoTypeError);

        var version = Convert.ToHexStringLower(SHA256.HashData(data))[..32];

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);
        if (await db.LockTenantAsync(tenantId) is null) return Unauthorized();

        var logo = await db.TenantLogos.FirstOrDefaultAsync(l => l.TenantId == tenantId);
        if (logo?.Version != version)
        {
            Audit(tenantId, "tenant.logo", new { logoVersion = logo?.Version }, new { logoVersion = version });
            if (logo is null)
            {
                logo = new TenantLogo { TenantId = tenantId };
                db.TenantLogos.Add(logo);
            }

            (logo.Data, logo.ContentType, logo.Version) = (data, type, version);
            await db.SaveChangesAsync();
            await transaction.CommitAsync();
        }

        return Ok(new { logoVersion = version });
    }

    [HttpDelete("/tenant/logo")]
    [Authorize(Roles = "Owner")]
    public async Task<IActionResult> DeleteLogo()
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);
        if (await db.LockTenantAsync(tenantId) is null) return Unauthorized();

        var logo = await db.TenantLogos.FirstOrDefaultAsync(l => l.TenantId == tenantId);
        if (logo is not null)
        {
            Audit(tenantId, "tenant.logo", new { logoVersion = logo.Version }, null);
            db.TenantLogos.Remove(logo);
            await db.SaveChangesAsync();
            await transaction.CommitAsync();
        }

        return NoContent();
    }

    // Public: the booking page loads it with <img> from another origin.
    [HttpGet("/tenants/by-slug/{slug}/logo")]
    public async Task<IActionResult> GetLogo(string slug, [FromQuery] string? v)
    {
        var tenant = await db.Tenants
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(t => t.Slug.ToLower() == slug.ToLower() && t.IsActive);
        if (tenant is null) return NotFound();

        var logos = db.TenantLogos
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(l => l.TenantId == tenant.Id);

        // Without the image first: a browser that already has it needs no bytes read.
        var version = await logos.Select(l => l.Version).FirstOrDefaultAsync();
        if (version is null) return NotFound();

        var etag = ETagOf(version);
        if (Request.GetTypedHeaders().IfNoneMatch.Any(
                t => t.Equals(EntityTagHeaderValue.Any) || t.Compare(etag, useStrongComparison: false)))
        {
            SetLogoHeaders(version, v);
            Response.Headers.ETag = etag.ToString();
            return StatusCode(StatusCodes.Status304NotModified);
        }

        // One row read whole, so the bytes and the version belong together even if the
        // logo was replaced since the query above.
        var logo = await logos.FirstOrDefaultAsync();
        if (logo is null) return NotFound();

        SetLogoHeaders(logo.Version, v);
        return File(logo.Data, logo.ContentType, null, ETagOf(logo.Version));
    }

    private static EntityTagHeaderValue ETagOf(string version) => new($"\"{version}\"");

    private void SetLogoHeaders(string version, string? requested)
    {
        Response.Headers.XContentTypeOptions = "nosniff";
        // Only the address that names this very image may be kept for long.
        Response.Headers.CacheControl = requested == version
            ? "public, max-age=31536000, immutable"
            : "public, max-age=60";
    }

    // The owner's account did it, never the worker of a token.
    private void Audit(Guid tenantId, string action, object? oldValue, object? newValue) =>
        audit.Add(nameof(Tenant), tenantId, action, oldValue, newValue, asAccount: true);

    private BadRequestObjectResult Error(string error) => BadRequest(new { error });

    private ObjectResult TooLarge() =>
        StatusCode(StatusCodes.Status413PayloadTooLarge, new { error = LogoSizeError });

    private static TenantSettingsResponse Settings(Tenant tenant, string? logoVersion) =>
        new(tenant.Name, tenant.Slug, tenant.Address, tenant.Phone, tenant.BrandColor, logoVersion);

    private static string? TrimToNull(string? value) =>
        value?.Trim() is { Length: > 0 } trimmed ? trimmed : null;

    [GeneratedRegex(@"^#[0-9A-Fa-f]{6}\z")]
    private static partial Regex HexColor();
}
