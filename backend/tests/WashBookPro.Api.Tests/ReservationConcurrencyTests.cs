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

// The shared factory's reservation rate limit is out of reach (PostgresFixture),
// so parallel public POSTs are not answered with 429.
[Collection(ApiCollection.Name)]
public sealed class ReservationConcurrencyTests(PostgresFixture fixture)
{
    private static readonly DateOnly Date = new(2030, 1, 15);

    private readonly TestData _data = new(fixture);

    private sealed record Slot(Guid BayId, DateTimeOffset StartsAt);

    [Fact]
    public async Task Parallel_requests_for_same_slot_create_exactly_one_reservation()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();
        await WarmUpAsync(client, tenant, service);

        var responses = await Task.WhenAll(Enumerable.Range(0, 10)
            .Select(_ => PostAsync(client, tenant, service, bayA, At(9, 0))));

        Assert.Equal(1, responses.Count(r => r.StatusCode == HttpStatusCode.Created));
        Assert.Equal(9, responses.Count(r => r.StatusCode == HttpStatusCode.Conflict));
        Assert.Equal(1, await CountReservationsAsync(tenant.Id));
        Assert.Single(fixture.Email.Sent, e => e.TenantName == tenant.Name);
    }

    [Fact]
    public async Task Parallel_requests_for_same_time_on_two_bays_both_succeed()
    {
        var (tenant, bayA, bayB, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();
        await WarmUpAsync(client, tenant, service);

        var responses = await Task.WhenAll(
            PostAsync(client, tenant, service, bayA, At(9, 0)),
            PostAsync(client, tenant, service, bayB, At(9, 0)));

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.Created, r.StatusCode));
        Assert.Equal(2, await CountReservationsAsync(tenant.Id));
    }

    [Fact]
    public async Task Parallel_overlapping_requests_on_one_bay_create_exactly_one_reservation()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();
        await WarmUpAsync(client, tenant, service);

        // 09:00, 09:05 ... 09:25 with a 30 min service: every pair overlaps.
        var responses = await Task.WhenAll(Enumerable.Range(0, 6)
            .Select(i => PostAsync(client, tenant, service, bayA, At(9, i * 5))));

        Assert.Equal(1, responses.Count(r => r.StatusCode == HttpStatusCode.Created));
        Assert.Equal(5, responses.Count(r => r.StatusCode == HttpStatusCode.Conflict));
        Assert.Equal(1, await CountReservationsAsync(tenant.Id));
    }

    [Fact]
    public async Task NoShow_reservation_frees_the_slot()
    {
        var (tenant, bayA, bayB, service) = await ArrangeAsync();
        // Bay B is blocked all day, so the offered slot can only come from bay A.
        await _data.CreateReservationAsync(
            tenant.Id, bayB.Id, service.Id, At(7, 0).UtcDateTime, At(17, 0).UtcDateTime);
        await _data.CreateReservationAsync(
            tenant.Id, bayA.Id, service.Id,
            At(8, 30).UtcDateTime, At(9, 0).UtcDateTime, ReservationStatus.NoShow);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var slots = await client.GetFromJsonAsync<List<Slot>>(
            AvailabilityUrl(tenant, service), TestContext.Current.CancellationToken);

        Assert.Contains(slots!, s => s.BayId == bayA.Id && s.StartsAt == At(8, 30));

        var response = await PostAsync(client, tenant, service, bayA, At(8, 30));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Theory]
    [InlineData(5)]
    [InlineData(99)]
    public async Task Patch_status_rejects_no_show_and_undefined_values(int status)
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        var reservation = await _data.CreateReservationAsync(
            tenant.Id, bayA.Id, service.Id, At(9, 0).UtcDateTime, At(9, 30).UtcDateTime);
        using var client = fixture.Factory.CreateClient();
        var email = await _data.CreateUserAsync(tenant.Id, "Worker");
        client.DefaultRequestHeaders.Authorization = new("Bearer", await _data.LoginAsync(client, email));

        var response = await client.PatchAsJsonAsync(
            $"/reservations/{reservation.Id}/status", new { status }, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var stored = await _data.GetReservationAsync(reservation.Id);
        Assert.Equal(ReservationStatus.Confirmed, stored!.Status);
    }

    private async Task<(Tenant Tenant, Bay BayA, Bay BayB, Service Service)> ArrangeAsync()
    {
        var tenant = await _data.CreateTenantAsync();
        var bayA = await _data.CreateBayAsync(tenant.Id, "A");
        var bayB = await _data.CreateBayAsync(tenant.Id, "B");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        return (tenant, bayA, bayB, service);
    }

    // Opens database connections up front. With a cold pool the requests would be
    // staggered by connection setup and might never actually race.
    private static Task WarmUpAsync(HttpClient client, Tenant tenant, Service service) =>
        Task.WhenAll(Enumerable.Range(0, 10)
            .Select(_ => client.GetAsync(AvailabilityUrl(tenant, service), TestContext.Current.CancellationToken)));

    private static string AvailabilityUrl(Tenant tenant, Service service) =>
        $"/availability?date={Date:yyyy-MM-dd}&serviceId={service.Id}&tenantSlug={tenant.Slug}";

    // Every call uses its own phone number: each request is a different customer.
    private static Task<HttpResponseMessage> PostAsync(
        HttpClient client, Tenant tenant, Service service, Bay bay, DateTimeOffset startsAt) =>
        client.PostAsJsonAsync(
            "/reservations",
            new
            {
                tenantSlug = tenant.Slug,
                serviceId = service.Id,
                bayId = bay.Id,
                startsAt = startsAt.UtcDateTime,
                customerName = "Test Customer",
                customerPhone = "06" + Random.Shared.Next(10_000_000, 100_000_000),
                customerEmail = "customer@tests.local",
            },
            TestContext.Current.CancellationToken);

    private async Task<int> CountReservationsAsync(Guid tenantId)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Reservations.IgnoreQueryFilters()
            .CountAsync(r => r.TenantId == tenantId, TestContext.Current.CancellationToken);
    }

    private static DateTimeOffset At(int hour, int minute) =>
        new(Date.Year, Date.Month, Date.Day, hour, minute, 0, TimeSpan.Zero);
}
