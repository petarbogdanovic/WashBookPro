using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// An online booking is at most 60 Belgrade calendar days ahead. The clocks change on
// 2027-03-28: that is day 60 counted from 2027-01-27, and the 29th from 2027-01-28.
[Collection(ApiCollection.Name)]
public sealed class ReservationHorizonTests(PostgresFixture fixture)
{
    private const string TooFarAheadError = "Online rezervacija je moguća najviše 60 dana unapred.";

    private readonly TestData _data = new(fixture);

    // Open 08:00-18:00 and a 30 minute service: 17:30 is the last bookable time of a day.
    [Theory]
    // Today is 27 January, one second before midnight in Belgrade.
    [InlineData("2027-01-27T22:59:59Z", "2027-03-28T15:30:00Z", HttpStatusCode.Created)]
    [InlineData("2027-01-27T22:59:59Z", "2027-03-29T06:00:00Z", HttpStatusCode.BadRequest)]
    // Midnight: today is 28 January.
    [InlineData("2027-01-27T23:00:00Z", "2027-03-29T15:30:00Z", HttpStatusCode.Created)]
    [InlineData("2027-01-27T23:00:00Z", "2027-03-30T06:00:00Z", HttpStatusCode.BadRequest)]
    // Both starts are 28 March in UTC. The second is already the 29th in Belgrade. The
    // first is inside the limit and refused only because the wash is closed.
    [InlineData("2027-01-27T12:00:00Z", "2027-03-28T21:59:59Z", HttpStatusCode.Conflict)]
    [InlineData("2027-01-27T12:00:00Z", "2027-03-28T22:00:00Z", HttpStatusCode.BadRequest)]
    public async Task Online_booking_is_at_most_sixty_days_ahead(string now, string startsAt, HttpStatusCode expected)
    {
        var (tenant, bayId, serviceId) = await ArrangeAsync();
        using var factory = new MovableClock(now).Factory(fixture);
        using var client = factory.CreateClient();

        var response = await client.PostAsJsonAsync(
            "/reservations", Body(tenant.Slug, serviceId, bayId, startsAt), TestContext.Current.CancellationToken);

        if (expected == HttpStatusCode.BadRequest)
            await WashScenario.AssertErrorAsync(response, expected, TooFarAheadError);
        else
            Assert.Equal(expected, response.StatusCode);

        var written = expected == HttpStatusCode.Created ? 1 : 0;
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.Equal(written, await db.Reservations.IgnoreQueryFilters()
            .CountAsync(r => r.TenantId == tenant.Id, TestContext.Current.CancellationToken));
        Assert.Equal(written, await db.Customers.IgnoreQueryFilters()
            .CountAsync(c => c.TenantId == tenant.Id, TestContext.Current.CancellationToken));
        Assert.Equal(written, fixture.Email.Sent.Count(e => e.TenantName == tenant.Name));
    }

    [Fact]
    public async Task A_phone_booking_may_be_sixty_one_days_ahead()
    {
        var (tenant, bayId, serviceId) = await ArrangeAsync();
        using var factory = new MovableClock("2027-01-27T12:00:00Z").Factory(fixture);
        using var client = factory.CreateClient();
        var email = await _data.CreateUserAsync(tenant.Id, "Worker");
        client.DefaultRequestHeaders.Authorization = new("Bearer", await _data.LoginAsync(client, email));

        var response = await client.PostAsJsonAsync(
            "/reservations/walk-in", Body(tenant.Slug, serviceId, bayId, "2027-03-29T06:00:00Z"),
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    private async Task<(Modules.Tenants.Entities.Tenant Tenant, Guid BayId, Guid ServiceId)> ArrangeAsync()
    {
        var tenant = await _data.CreateTenantAsync();
        var bay = await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        return (tenant, bay.Id, service.Id);
    }

    // The walk-in endpoint ignores the slug: its tenant comes from the token.
    private static object Body(string tenantSlug, Guid serviceId, Guid bayId, string startsAt) => new
    {
        tenantSlug,
        serviceId,
        bayId,
        startsAt,
        customerName = "Test Customer",
        customerPhone = "0641234567",
        customerEmail = "customer@tests.local",
    };
}
