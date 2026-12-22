using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Auth.Entities;
using WashBookPro.Api.Modules.Tenants;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// ADR-031 point 8: staff email is globally unique and always stored normalized (lower + trim).
[Collection(ApiCollection.Name)]
public sealed class StaffEmailUniquenessTests(PostgresFixture fixture)
{
    private readonly TestData _data = new(fixture);

    [Fact]
    public async Task Duplicate_email_in_another_tenant_violates_unique_index()
    {
        var tenantA = await _data.CreateTenantAsync();
        var tenantB = await _data.CreateTenantAsync();
        var email = await _data.CreateUserAsync(tenantA.Id, "Owner");

        var ex = await Assert.ThrowsAsync<DbUpdateException>(() => InsertUserAsync(tenantB.Id, email));

        var pg = Assert.IsType<PostgresException>(ex.InnerException);
        Assert.Equal("23505", pg.SqlState);
        Assert.Equal("IX_Users_Email", pg.ConstraintName);
    }

    [Fact]
    public async Task Different_email_in_another_tenant_is_saved()
    {
        var tenantA = await _data.CreateTenantAsync();
        var tenantB = await _data.CreateTenantAsync();
        await _data.CreateUserAsync(tenantA.Id, "Owner");
        var otherEmail = NewEmail("owner");

        await InsertUserAsync(tenantB.Id, otherEmail);

        Assert.Equal(1, await CountUsersAsync(otherEmail));
    }

    [Fact]
    public async Task Uppercase_email_bypassing_app_violates_check_when_lowercase_twin_exists()
    {
        var tenantA = await _data.CreateTenantAsync();
        var tenantB = await _data.CreateTenantAsync();
        var email = await _data.CreateUserAsync(tenantA.Id, "Owner");

        var ex = await Assert.ThrowsAsync<DbUpdateException>(
            () => InsertUserAsync(tenantB.Id, email.ToUpperInvariant()));

        var pg = Assert.IsType<PostgresException>(ex.InnerException);
        Assert.Equal("23514", pg.SqlState);
        Assert.Equal("CK_Users_Email_Normalized", pg.ConstraintName);
    }

    [Fact]
    public async Task Uppercase_email_bypassing_app_violates_check_without_twin()
    {
        var tenant = await _data.CreateTenantAsync();
        var email = NewEmail("owner").ToUpperInvariant();

        var ex = await Assert.ThrowsAsync<DbUpdateException>(() => InsertUserAsync(tenant.Id, email));

        var pg = Assert.IsType<PostgresException>(ex.InnerException);
        Assert.Equal("23514", pg.SqlState);
        Assert.Equal("CK_Users_Email_Normalized", pg.ConstraintName);
    }

    [Fact]
    public async Task Padded_email_bypassing_app_violates_check_when_twin_exists()
    {
        var tenantA = await _data.CreateTenantAsync();
        var tenantB = await _data.CreateTenantAsync();
        var email = await _data.CreateUserAsync(tenantA.Id, "Owner");

        var ex = await Assert.ThrowsAsync<DbUpdateException>(
            () => InsertUserAsync(tenantB.Id, "  " + email + " "));

        var pg = Assert.IsType<PostgresException>(ex.InnerException);
        Assert.Equal("23514", pg.SqlState);
        Assert.Equal("CK_Users_Email_Normalized", pg.ConstraintName);
    }

    [Fact]
    public async Task Padded_email_bypassing_app_violates_check_without_twin()
    {
        var tenant = await _data.CreateTenantAsync();
        var email = "  " + NewEmail("owner") + " ";

        var ex = await Assert.ThrowsAsync<DbUpdateException>(() => InsertUserAsync(tenant.Id, email));

        var pg = Assert.IsType<PostgresException>(ex.InnerException);
        Assert.Equal("23514", pg.SqlState);
        Assert.Equal("CK_Users_Email_Normalized", pg.ConstraintName);
    }

    [Fact]
    public async Task Bootstrap_rejects_normalized_duplicate_of_existing_user_and_creates_nothing()
    {
        var existingTenant = await _data.CreateTenantAsync();
        var existingEmail = await _data.CreateUserAsync(existingTenant.Id, "Owner");
        var options = NewOptions() with { OwnerEmail = "  " + existingEmail.ToUpperInvariant() + "  " };
        var usersBefore = await CountUsersAsync(existingEmail);
        var tenantsBefore = await CountTenantsAsync();

        var result = await RunBootstrapAsync(options);

        Assert.Equal(TenantBootstrapResult.EmailAlreadyExists, result);
        Assert.False(await TenantExistsAsync(options.TenantSlug));
        Assert.Equal(usersBefore, await CountUsersAsync(existingEmail));
        Assert.Equal(tenantsBefore, await CountTenantsAsync());
        Assert.Equal(0, await CountUsersAsync(options.WorkerEmail.Trim().ToLowerInvariant()));
    }

    [Fact]
    public async Task Bootstrap_rejects_owner_and_worker_equal_after_normalization()
    {
        var suffix = Guid.NewGuid().ToString("N");
        var options = NewOptions() with
        {
            OwnerEmail = $"same-{suffix}@x.rs",
            WorkerEmail = $" SAME-{suffix}@X.rs ",
        };
        var tenantsBefore = await CountTenantsAsync();

        var result = await RunBootstrapAsync(options);

        Assert.Equal(TenantBootstrapResult.InvalidConfiguration, result);
        Assert.False(await TenantExistsAsync(options.TenantSlug));
        Assert.Equal(0, await CountUsersAsync($"same-{suffix}@x.rs"));
        Assert.Equal(tenantsBefore, await CountTenantsAsync());
    }

    [Fact]
    public async Task Bootstrap_stores_normalized_emails()
    {
        var suffix = Guid.NewGuid().ToString("N");
        var options = NewOptions() with
        {
            OwnerEmail = $"  Owner-{suffix}@Tests.LOCAL ",
            WorkerEmail = $" WORKER-{suffix}@tests.local  ",
        };

        var result = await RunBootstrapAsync(options);

        Assert.Equal(TenantBootstrapResult.Created, result);

        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var tenant = await db.Tenants.IgnoreQueryFilters()
            .FirstOrDefaultAsync(t => t.Slug == options.TenantSlug, TestContext.Current.CancellationToken);
        Assert.NotNull(tenant);
        var users = await db.Users.IgnoreQueryFilters()
            .Where(u => u.TenantId == tenant!.Id)
            .ToListAsync(TestContext.Current.CancellationToken);

        Assert.Equal(2, users.Count);
        Assert.Equal($"owner-{suffix}@tests.local", users.Single(u => u.Role == "Owner").Email);
        Assert.Equal($"worker-{suffix}@tests.local", users.Single(u => u.Role == "Worker").Email);
    }

    [Fact]
    public async Task Login_with_uppercase_email_succeeds()
    {
        var tenant = await _data.CreateTenantAsync();
        var email = await _data.CreateUserAsync(tenant.Id, "Owner");

        var response = await LoginRawAsync(new { email = email.ToUpperInvariant(), password = "Test123!" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Login_with_surrounding_spaces_succeeds()
    {
        var tenant = await _data.CreateTenantAsync();
        var email = await _data.CreateUserAsync(tenant.Id, "Owner");

        var response = await LoginRawAsync(new { email = "  " + email + "  ", password = "Test123!" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Login_with_unknown_email_returns_401()
    {
        var response = await LoginRawAsync(new { email = NewEmail("ghost"), password = "Test123!" });

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task Login_with_null_email_returns_400()
    {
        var response = await LoginRawAsync(new { email = (string?)null, password = "Test123!" });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Login_with_empty_email_returns_401()
    {
        var response = await LoginRawAsync(new { email = "", password = "Test123!" });

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task Login_with_whitespace_only_email_returns_401()
    {
        var response = await LoginRawAsync(new { email = "   ", password = "Test123!" });

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    private async Task<HttpResponseMessage> LoginRawAsync(object body)
    {
        using var client = fixture.Factory.CreateClient();
        return await client.PostAsJsonAsync("/auth/login", body, TestContext.Current.CancellationToken);
    }

    // Writes the email exactly as given, bypassing StaffEmail.Normalize.
    private async Task InsertUserAsync(Guid tenantId, string rawEmail)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        db.Users.Add(new User
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            Email = rawEmail,
            PasswordHash = BCrypt.Net.BCrypt.HashPassword("Test123!"),
            Role = "Owner",
            CreatedAt = DateTimeOffset.UtcNow,
        });
        await db.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    private async Task<int> CountUsersAsync(string exactEmail)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Users.IgnoreQueryFilters()
            .CountAsync(u => u.Email == exactEmail, TestContext.Current.CancellationToken);
    }

    private async Task<int> CountTenantsAsync()
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Tenants.IgnoreQueryFilters().CountAsync(TestContext.Current.CancellationToken);
    }

    private async Task<bool> TenantExistsAsync(string slug)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Tenants.IgnoreQueryFilters()
            .AnyAsync(t => t.Slug == slug, TestContext.Current.CancellationToken);
    }

    private async Task<TenantBootstrapResult> RunBootstrapAsync(TenantBootstrapOptions options)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await TenantBootstrap.RunAsync(db, options, NullLogger.Instance, TestContext.Current.CancellationToken);
    }

    private static TenantBootstrapOptions NewOptions()
    {
        var suffix = Guid.NewGuid().ToString("N")[..12];
        return new TenantBootstrapOptions(
            TenantName: "Test Wash " + suffix,
            TenantSlug: "test-wash-" + suffix,
            Address: null,
            Phone: null,
            OpeningTime: new TimeOnly(8, 0),
            ClosingTime: new TimeOnly(18, 0),
            OwnerEmail: NewEmail("owner"),
            OwnerPassword: "LongEnoughPassword1",
            WorkerEmail: NewEmail("worker"),
            WorkerPassword: "LongEnoughPassword2");
    }

    private static string NewEmail(string role) => $"{role}-{Guid.NewGuid():N}@tests.local";
}
