using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// A switched-off wash answers the public like one that does not exist.
[Collection(ApiCollection.Name)]
public sealed class InactiveTenantPublicTests(PostgresFixture fixture)
{
    private const string UnknownSlug = "no-such-wash";
    private readonly TestData _data = new(fixture);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Availability_of_an_inactive_wash_is_answered_like_an_unknown_one()
    {
        var (slug, serviceId, _, _) = await InactiveWashAsync();
        var clock = MovableClock.BeforeTestBookings();
        await using var factory = clock.Factory(fixture);
        using var client = factory.CreateClient();

        var inactive = await client.GetAsync($"/availability?date=2030-01-15&serviceId={serviceId}&tenantSlug={slug}", Ct);
        var unknown = await client.GetAsync($"/availability?date=2030-01-15&serviceId={serviceId}&tenantSlug={UnknownSlug}", Ct);

        await AssertSameAsync(unknown, inactive);
    }

    [Fact]
    public async Task Booking_at_an_inactive_wash_is_answered_like_an_unknown_one_and_stores_nothing()
    {
        var (slug, serviceId, bayId, tenantId) = await InactiveWashAsync();
        var clock = MovableClock.BeforeTestBookings();
        await using var factory = clock.Factory(fixture);
        using var client = factory.CreateClient();
        var address = $"kupac-{Guid.NewGuid():N}@tests.local";

        Task<HttpResponseMessage> BookAsync(string tenantSlug) => client.PostAsJsonAsync("/reservations", new
        {
            tenantSlug,
            serviceId,
            bayId,
            startsAt = "2030-01-15T09:00:00Z",
            customerName = "Test Customer",
            customerPhone = "0601234567",
            customerEmail = address,
        }, Ct);

        var inactive = await BookAsync(slug);
        var unknown = await BookAsync(UnknownSlug);

        await AssertSameAsync(unknown, inactive);
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await db.Reservations.IgnoreQueryFilters().AnyAsync(r => r.TenantId == tenantId, Ct));
        Assert.False(await db.Customers.IgnoreQueryFilters().AnyAsync(c => c.TenantId == tenantId, Ct));
        Assert.DoesNotContain(fixture.Email.Sent, e => e.ToEmail == address);
    }

    private async Task<(string Slug, Guid ServiceId, Guid BayId, Guid TenantId)> InactiveWashAsync()
    {
        var tenant = await _data.CreateTenantAsync();
        var bay = await _data.CreateBayAsync(tenant.Id, "Boks 1");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        await db.Tenants.IgnoreQueryFilters().Where(t => t.Id == tenant.Id)
            .ExecuteUpdateAsync(t => t.SetProperty(x => x.IsActive, false), Ct);
        return (tenant.Slug, service.Id, bay.Id, tenant.Id);
    }

    private static async Task AssertSameAsync(HttpResponseMessage expected, HttpResponseMessage actual)
    {
        Assert.Equal(HttpStatusCode.NotFound, expected.StatusCode);
        Assert.Equal(expected.StatusCode, actual.StatusCode);
        Assert.Equal(
            await expected.Content.ReadAsStringAsync(Ct), await actual.Content.ReadAsStringAsync(Ct));
    }
}
