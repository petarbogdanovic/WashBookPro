using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Modules.Workers.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// Tenant isolation for the reservation endpoints: a user of tenant A must never read,
// modify, cancel or create anything in tenant B (ADR-027, testing plan).
[Collection(ApiCollection.Name)]
public sealed class TenantIsolationReservationsTests(PostgresFixture fixture)
{
    private static readonly DateOnly Date = new(2030, 1, 15);

    private const string DateQuery = "2030-01-15";

    private readonly TestData _data = new(fixture);

    private sealed record TenantFixture(
        Tenant Tenant,
        Bay Bay,
        Service Service,
        Reservation Reservation,
        string OwnerEmail,
        string WorkerEmail);

    // ---- PATCH /reservations/{id}/status ------------------------------------------

    [Theory]
    [InlineData("Owner")]
    [InlineData("Worker")]
    public async Task Patch_status_of_other_tenants_reservation_returns_404_and_leaves_it_unchanged(string role)
    {
        var (a, b) = await ArrangeAsync();
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsync(client, a, role);

        var response = await client.PatchAsJsonAsync(
            $"/reservations/{b.Reservation.Id}/status",
            new { status = (int)ReservationStatus.Cancelled },
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var stored = await _data.GetReservationAsync(b.Reservation.Id);
        Assert.NotNull(stored);
        Assert.Equal(ReservationStatus.Confirmed, stored.Status);
        Assert.Equal(b.Tenant.Id, stored.TenantId);
    }

    // ---- DELETE /reservations/{id} ------------------------------------------------

    [Theory]
    [InlineData("Owner")]
    [InlineData("Worker")]
    public async Task Delete_other_tenants_reservation_returns_404_and_leaves_it_unchanged(string role)
    {
        var (a, b) = await ArrangeAsync();
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsync(client, a, role);

        var response = await client.DeleteAsync($"/reservations/{b.Reservation.Id}", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var stored = await _data.GetReservationAsync(b.Reservation.Id);
        Assert.NotNull(stored);
        Assert.Equal(ReservationStatus.Confirmed, stored.Status);
    }

    // ---- GET /reservations?date= and /reservations/stats --------------------------

    [Theory]
    [InlineData("Owner")]
    [InlineData("Worker")]
    public async Task List_reservations_does_not_contain_other_tenants_reservations(string role)
    {
        var (a, b) = await ArrangeAsync();
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsync(client, a, role);

        var response = await client.GetAsync($"/reservations?date={DateQuery}", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var ids = await ReadIdsAsync(response);
        Assert.Contains(a.Reservation.Id, ids);
        Assert.DoesNotContain(b.Reservation.Id, ids);
        Assert.Single(ids);
    }

    [Fact]
    public async Task Stats_as_owner_do_not_include_other_tenants_data()
    {
        var (a, b) = await ArrangeAsync();
        // Extra completed + cancelled reservations in B so any leak changes the numbers.
        await _data.CreateReservationAsync(b.Tenant.Id, b.Bay.Id, b.Service.Id,
            At(11, 0), At(11, 30), ReservationStatus.Completed);
        await _data.CreateReservationAsync(b.Tenant.Id, b.Bay.Id, b.Service.Id,
            At(12, 0), At(12, 30), ReservationStatus.Completed);
        await _data.CreateReservationAsync(b.Tenant.Id, b.Bay.Id, b.Service.Id,
            At(13, 0), At(13, 30), ReservationStatus.Cancelled);
        await _data.CreateReservationAsync(a.Tenant.Id, a.Bay.Id, a.Service.Id,
            At(11, 0), At(11, 30), ReservationStatus.Completed);
        // Completed work and money come from the washes: one for A, two for B.
        await ChargedWashAsync(a.Tenant.Id, a.Bay.Id, a.Service.Id, At(11, 0));
        await ChargedWashAsync(b.Tenant.Id, b.Bay.Id, b.Service.Id, At(11, 0));
        await ChargedWashAsync(b.Tenant.Id, b.Bay.Id, b.Service.Id, At(12, 0));

        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsync(client, a, "Owner");

        var response = await client.GetAsync($"/reservations/stats?date={DateQuery}", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        var today = json.RootElement.GetProperty("today");
        var month = json.RootElement.GetProperty("month");
        // A has exactly: 1 Confirmed (from Arrange) + 1 Completed (1000 RSD).
        Assert.Equal(2, today.GetProperty("total").GetInt32());
        Assert.Equal(1, today.GetProperty("completed").GetInt32());
        Assert.Equal(0, today.GetProperty("cancelled").GetInt32());
        Assert.Equal(1000, today.GetProperty("revenueRsd").GetDecimal());
        Assert.Equal(2, month.GetProperty("total").GetInt32());
        Assert.Equal(1, month.GetProperty("completed").GetInt32());
        Assert.Equal(1000, month.GetProperty("revenueRsd").GetDecimal());
    }

    // ---- POST /reservations/walk-in -----------------------------------------------

    [Theory]
    [InlineData("Owner")]
    [InlineData("Worker")]
    public async Task Walk_in_with_other_tenants_bay_is_rejected_and_creates_nothing(string role)
    {
        var (a, b) = await ArrangeAsync();
        var before = await CountTenantDataAsync(b.Tenant.Id);
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsync(client, a, role);

        var response = await client.PostAsJsonAsync(
            "/reservations/walk-in", Body(a.Service.Id, b.Bay.Id), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Contains("Bay not found", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal(before, await CountTenantDataAsync(b.Tenant.Id));
        Assert.Equal(1, (await CountTenantDataAsync(a.Tenant.Id)).Reservations);
    }

    [Theory]
    [InlineData("Owner")]
    [InlineData("Worker")]
    public async Task Walk_in_with_other_tenants_service_is_rejected_and_creates_nothing(string role)
    {
        var (a, b) = await ArrangeAsync();
        var before = await CountTenantDataAsync(b.Tenant.Id);
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsync(client, a, role);

        var response = await client.PostAsJsonAsync(
            "/reservations/walk-in", Body(b.Service.Id, a.Bay.Id), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Contains("Service not found", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal(before, await CountTenantDataAsync(b.Tenant.Id));
        Assert.Equal(1, (await CountTenantDataAsync(a.Tenant.Id)).Reservations);
    }

    // ---- POST /reservations (public, by slug) -------------------------------------

    [Fact]
    public async Task Public_create_with_slug_of_A_and_bay_of_B_is_rejected_and_creates_nothing()
    {
        var (a, b) = await ArrangeAsync();
        var before = await CountTenantDataAsync(b.Tenant.Id);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var body = Body(a.Service.Id, b.Bay.Id);
        body["tenantSlug"] = a.Tenant.Slug;
        var response = await client.PostAsJsonAsync("/reservations", body, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Contains("Bay not found", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal(before, await CountTenantDataAsync(b.Tenant.Id));
        Assert.Equal(1, (await CountTenantDataAsync(a.Tenant.Id)).Reservations);
    }

    [Fact]
    public async Task Public_create_with_slug_of_A_and_service_of_B_is_rejected_and_creates_nothing()
    {
        var (a, b) = await ArrangeAsync();
        var before = await CountTenantDataAsync(b.Tenant.Id);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var body = Body(b.Service.Id, a.Bay.Id);
        body["tenantSlug"] = a.Tenant.Slug;
        var response = await client.PostAsJsonAsync("/reservations", body, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Contains("Service not found", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal(before, await CountTenantDataAsync(b.Tenant.Id));
        Assert.Equal(1, (await CountTenantDataAsync(a.Tenant.Id)).Reservations);
    }

    // ---- positive controls: the same request shapes succeed with the tenant's own IDs ----

    [Theory]
    [InlineData("Owner")]
    [InlineData("Worker")]
    public async Task Walk_in_with_own_bay_and_service_returns_201_control(string role)
    {
        var (a, _) = await ArrangeAsync();
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsync(client, a, role);

        var response = await client.PostAsJsonAsync(
            "/reservations/walk-in", Body(a.Service.Id, a.Bay.Id), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Fact]
    public async Task Public_create_with_own_slug_bay_and_service_returns_201_control()
    {
        var (a, _) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var body = Body(a.Service.Id, a.Bay.Id);
        body["tenantSlug"] = a.Tenant.Slug;
        var response = await client.PostAsJsonAsync("/reservations", body, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    // ---- regression: tenantSlug query must not override the JWT tenant -------------

    [Theory]
    [InlineData("Owner")]
    [InlineData("Worker")]
    public async Task List_reservations_ignores_tenantSlug_of_other_tenant_in_query(string role)
    {
        var (a, b) = await ArrangeAsync();
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsync(client, a, role);

        var response = await client.GetAsync(
            $"/reservations?date={DateQuery}&tenantSlug={b.Tenant.Slug}", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var ids = await ReadIdsAsync(response);
        Assert.Contains(a.Reservation.Id, ids);
        Assert.DoesNotContain(b.Reservation.Id, ids);
        Assert.Single(ids);
    }

    // ---- helpers ------------------------------------------------------------------

    private async Task<(TenantFixture A, TenantFixture B)> ArrangeAsync() =>
        (await CreateTenantFixtureAsync(), await CreateTenantFixtureAsync());

    private async Task<TenantFixture> CreateTenantFixtureAsync()
    {
        var tenant = await _data.CreateTenantAsync();
        var bay = await _data.CreateBayAsync(tenant.Id, "Bay");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        var reservation = await _data.CreateReservationAsync(
            tenant.Id, bay.Id, service.Id, At(9, 0), At(9, 30), ReservationStatus.Confirmed);
        var owner = await _data.CreateUserAsync(tenant.Id, "Owner");
        var worker = await _data.CreateUserAsync(tenant.Id, "Worker");
        return new TenantFixture(tenant, bay, service, reservation, owner, worker);
    }

    private async Task AuthenticateAsync(HttpClient client, TenantFixture tenant, string role)
    {
        var email = role == "Owner" ? tenant.OwnerEmail : tenant.WorkerEmail;
        var token = await _data.LoginAsync(client, email);
        client.DefaultRequestHeaders.Authorization = new("Bearer", token);
    }

    // Raw counts straight from the database, bypassing the tenant query filter.
    private async Task<(int Reservations, int Customers)> CountTenantDataAsync(Guid tenantId)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var reservations = await db.Reservations.IgnoreQueryFilters().CountAsync(r => r.TenantId == tenantId);
        var customers = await db.Customers.IgnoreQueryFilters().CountAsync(c => c.TenantId == tenantId);
        return (reservations, customers);
    }

    private static async Task<List<Guid>> ReadIdsAsync(HttpResponseMessage response)
    {
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return json.RootElement.EnumerateArray().Select(e => e.GetProperty("id").GetGuid()).ToList();
    }

    // A wash charged at 1000 RSD on that instant, written directly.
    private async Task ChargedWashAsync(Guid tenantId, Guid bayId, Guid serviceId, DateTime completedAt)
    {
        var worker = new Worker
        {
            Id = Guid.NewGuid(), TenantId = tenantId, Name = "Seed worker " + Guid.NewGuid().ToString("N")[..8],
            PinHash = "unused", CreatedAt = DateTimeOffset.UtcNow,
        };
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        db.Workers.Add(worker);
        db.Washes.Add(new Wash
        {
            Id = Guid.NewGuid(), TenantId = tenantId, BayId = bayId, ServiceId = serviceId, PlateNumber = "NS123AB",
            StartedByWorkerId = worker.Id, StartedAt = completedAt, CompletedByWorkerId = worker.Id,
            CompletedAt = completedAt, ListPriceRsd = 1000, PriceRsd = 1000, PaymentMethod = PaymentMethod.Cash,
        });
        await db.SaveChangesAsync();
    }

    private static DateTime At(int hour, int minute) =>
        new DateTimeOffset(Date.Year, Date.Month, Date.Day, hour, minute, 0, TimeSpan.Zero).UtcDateTime;

    private static string NewPhone() => "06" + Random.Shared.Next(10_000_000, 100_000_000);

    // Free slot at 10:00Z (A and B only hold 09:00-09:30), so only isolation can cause a rejection.
    private static Dictionary<string, object?> Body(Guid serviceId, Guid bayId) => new()
    {
        ["serviceId"] = serviceId,
        ["bayId"] = bayId,
        ["startsAt"] = "2030-01-15T10:00:00Z",
        ["customerName"] = "Isolation Customer",
        ["customerPhone"] = NewPhone(),
        ["customerEmail"] = "customer@tests.local",
    };
}
