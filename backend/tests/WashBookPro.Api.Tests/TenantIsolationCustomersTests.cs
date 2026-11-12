using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// Customer is ITenantScoped but has no staff endpoint, so isolation is verified indirectly:
// through the walk-in customer match-by-phone, through the reservation list payload, and
// through a tenant-scoped AppDbContext built with the same global filter the app uses.
[Collection(ApiCollection.Name)]
public sealed class TenantIsolationCustomersTests(PostgresFixture fixture)
{
    private static readonly DateOnly Date = new(2030, 1, 15);

    private const string DateQuery = "2030-01-15";

    private readonly TestData _data = new(fixture);

    private sealed record TenantFixture(
        Tenant Tenant,
        Bay Bay,
        Service Service,
        string OwnerEmail,
        string WorkerEmail);

    private sealed class FixedTenantContext(Guid tenantId) : ITenantContext
    {
        public Guid? TenantId { get; } = tenantId;
    }

    // ---- (a) walk-in with a phone that exists only in tenant B --------------------

    [Theory]
    [InlineData("Owner")]
    [InlineData("Worker")]
    public async Task Walk_in_with_phone_of_other_tenants_customer_creates_new_customer_and_leaves_B_untouched(string role)
    {
        var (a, b) = await ArrangeAsync();
        var phone = NewPhone();
        var (bCustomer, _) = await CreateCustomerWithReservationAsync(b, "B Original Name", phone, At(9, 0));
        var bCustomersBefore = await CountCustomersAsync(b.Tenant.Id);
        var aCustomersBefore = await CountCustomersAsync(a.Tenant.Id);
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsync(client, a, role);

        var body = new Dictionary<string, object?>
        {
            ["serviceId"] = a.Service.Id,
            ["bayId"] = a.Bay.Id,
            ["startsAt"] = "2030-01-15T10:00:00Z",
            ["customerName"] = "A New Name",
            ["customerPhone"] = phone,
            ["customerEmail"] = "a-customer@tests.local",
        };
        var response = await client.PostAsJsonAsync("/reservations/walk-in", body, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);

        // B's customer is untouched.
        var bAfter = await GetCustomerAsync(bCustomer.Id);
        Assert.NotNull(bAfter);
        Assert.Equal(bCustomer.Id, bAfter.Id);
        Assert.Equal("B Original Name", bAfter.Name);
        Assert.Equal(phone, bAfter.Phone);
        Assert.Equal(b.Tenant.Id, bAfter.TenantId);
        Assert.Equal(bCustomersBefore, await CountCustomersAsync(b.Tenant.Id));

        // A got exactly one new customer, with the data A submitted.
        Assert.Equal(aCustomersBefore + 1, await CountCustomersAsync(a.Tenant.Id));
        var aCustomer = await GetCustomerByPhoneAsync(a.Tenant.Id, phone);
        Assert.NotNull(aCustomer);
        Assert.NotEqual(bCustomer.Id, aCustomer.Id);
        Assert.Equal("A New Name", aCustomer.Name);

        // The new reservation references A's customer, not B's.
        var reservation = await GetReservationAtAsync(a.Tenant.Id, At(10, 0));
        Assert.NotNull(reservation);
        Assert.Equal(aCustomer.Id, reservation.CustomerId);
        Assert.NotEqual(bCustomer.Id, reservation.CustomerId);
        var referenced = await GetCustomerAsync(reservation.CustomerId);
        Assert.NotNull(referenced);
        Assert.Equal(a.Tenant.Id, referenced.TenantId);
    }

    // ---- (b) reservation list payload carries customer data -----------------------

    [Theory]
    [InlineData("Owner")]
    [InlineData("Worker")]
    public async Task List_reservations_body_contains_no_customer_data_of_other_tenant(string role)
    {
        var (a, b) = await ArrangeAsync();
        var aName = "AlphaCustomer" + Guid.NewGuid().ToString("N")[..8];
        var aPhone = NewPhone();
        var bName = "BravoCustomer" + Guid.NewGuid().ToString("N")[..8];
        var bPhone = NewPhone();
        await CreateCustomerWithReservationAsync(a, aName, aPhone, At(9, 0));
        // Same queried date as A's reservation.
        await CreateCustomerWithReservationAsync(b, bName, bPhone, At(9, 0));
        await CreateCustomerWithReservationAsync(b, bName + "-2", NewPhone(), At(11, 0));
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsync(client, a, role);

        var response = await client.GetAsync($"/reservations?date={DateQuery}", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var raw = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        // Positive control: A's own customer data is in the payload.
        Assert.Contains(aName, raw);
        Assert.Contains(aPhone, raw);
        // B's customer data is not.
        Assert.DoesNotContain("BravoCustomer", raw);
        Assert.DoesNotContain(bName, raw);
        Assert.DoesNotContain(bPhone, raw);
    }

    // ---- (c) tenant-scoped DbContext applies the global filter to Customers -------

    [Fact]
    public async Task Tenant_scoped_db_context_does_not_see_other_tenants_customers()
    {
        var (a, b) = await ArrangeAsync();
        var (aCustomer, _) = await CreateCustomerWithReservationAsync(a, "Ctx A", NewPhone(), At(9, 0));
        var (bCustomer, _) = await CreateCustomerWithReservationAsync(b, "Ctx B", NewPhone(), At(9, 0));

        await using (var dbA = CreateScopedContext(a.Tenant.Id))
        {
            var visible = await dbA.Customers.ToListAsync(TestContext.Current.CancellationToken);
            Assert.NotEmpty(visible);
            Assert.All(visible, c => Assert.Equal(a.Tenant.Id, c.TenantId));
            Assert.Contains(visible, c => c.Id == aCustomer.Id);
            Assert.DoesNotContain(visible, c => c.Id == bCustomer.Id);

            Assert.Null(await dbA.Customers.FirstOrDefaultAsync(c => c.Id == bCustomer.Id, TestContext.Current.CancellationToken));
            Assert.NotNull(await dbA.Customers.FirstOrDefaultAsync(c => c.Id == aCustomer.Id, TestContext.Current.CancellationToken));
        }

        // Positive control: the same query shape as tenant B does find B's customer.
        await using (var dbB = CreateScopedContext(b.Tenant.Id))
        {
            var found = await dbB.Customers.FirstOrDefaultAsync(c => c.Id == bCustomer.Id, TestContext.Current.CancellationToken);
            Assert.NotNull(found);
            Assert.Equal(b.Tenant.Id, found.TenantId);
            Assert.Null(await dbB.Customers.FirstOrDefaultAsync(c => c.Id == aCustomer.Id, TestContext.Current.CancellationToken));
        }
    }

    // ---- helpers ------------------------------------------------------------------

    private async Task<(TenantFixture A, TenantFixture B)> ArrangeAsync() =>
        (await CreateTenantFixtureAsync(), await CreateTenantFixtureAsync());

    private async Task<TenantFixture> CreateTenantFixtureAsync()
    {
        var tenant = await _data.CreateTenantAsync();
        var bay = await _data.CreateBayAsync(tenant.Id, "Bay");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        var owner = await _data.CreateUserAsync(tenant.Id, "Owner");
        var worker = await _data.CreateUserAsync(tenant.Id, "Worker");
        return new TenantFixture(tenant, bay, service, owner, worker);
    }

    private async Task AuthenticateAsync(HttpClient client, TenantFixture tenant, string role)
    {
        var email = role == "Owner" ? tenant.OwnerEmail : tenant.WorkerEmail;
        var token = await _data.LoginAsync(client, email);
        client.DefaultRequestHeaders.Authorization = new("Bearer", token);
    }

    // TestData.CreateReservationAsync fixes the customer name/phone, so seed directly here.
    private async Task<(Customer Customer, Reservation Reservation)> CreateCustomerWithReservationAsync(
        TenantFixture tenant, string name, string phone, DateTime startsAtUtc)
    {
        var customer = new Customer
        {
            Id = Guid.NewGuid(),
            TenantId = tenant.Tenant.Id,
            Name = name,
            Phone = phone,
        };
        var reservation = new Reservation
        {
            Id = Guid.NewGuid(),
            TenantId = tenant.Tenant.Id,
            BayId = tenant.Bay.Id,
            ServiceId = tenant.Service.Id,
            CustomerId = customer.Id,
            StartsAt = startsAtUtc,
            EndsAt = startsAtUtc.AddMinutes(30),
            Status = ReservationStatus.Confirmed,
            CreatedBy = ReservationCreatedBy.Customer,
            CreatedAt = DateTime.UtcNow,
        };

        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        db.Customers.Add(customer);
        await db.SaveChangesAsync();
        db.Reservations.Add(reservation);
        await db.SaveChangesAsync();
        return (customer, reservation);
    }

    // Same AppDbContext type and model (so the same global filter) as the app, against the
    // test database, with a tenant context fixed to the given tenant.
    private AppDbContext CreateScopedContext(Guid tenantId)
    {
        string connectionString;
        using (var scope = fixture.Factory.Services.CreateScope())
        {
            connectionString = scope.ServiceProvider.GetRequiredService<AppDbContext>()
                .Database.GetConnectionString()!;
        }

        var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connectionString).Options;
        return new AppDbContext(options, new FixedTenantContext(tenantId));
    }

    // Raw reads from the database, bypassing the tenant query filter.
    private async Task<Customer?> GetCustomerAsync(Guid id)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Customers.IgnoreQueryFilters().FirstOrDefaultAsync(c => c.Id == id);
    }

    private async Task<Customer?> GetCustomerByPhoneAsync(Guid tenantId, string phone)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Customers.IgnoreQueryFilters()
            .FirstOrDefaultAsync(c => c.TenantId == tenantId && c.Phone == phone);
    }

    private async Task<int> CountCustomersAsync(Guid tenantId)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Customers.IgnoreQueryFilters().CountAsync(c => c.TenantId == tenantId);
    }

    private async Task<Reservation?> GetReservationAtAsync(Guid tenantId, DateTime startsAtUtc)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Reservations.IgnoreQueryFilters()
            .FirstOrDefaultAsync(r => r.TenantId == tenantId && r.StartsAt == startsAtUtc);
    }

    private static DateTime At(int hour, int minute) =>
        new DateTimeOffset(Date.Year, Date.Month, Date.Day, hour, minute, 0, TimeSpan.Zero).UtcDateTime;

    private static string NewPhone() => "06" + Random.Shared.Next(10_000_000, 100_000_000);
}
