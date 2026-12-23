using System.Net;
using System.Net.Http.Json;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

[Collection(ApiCollection.Name)]
public sealed class AvailabilityTests(PostgresFixture fixture)
{
    // Belgrade is UTC+1 in winter and UTC+2 in summer. Both dates are far in the future,
    // so the same-day cutoff never applies to them.
    private static readonly DateOnly Winter = new(2030, 1, 15);
    private static readonly DateOnly Summer = new(2030, 7, 16);

    private readonly TestData _data = new(fixture);

    public sealed record Slot(Guid BayId, string BayName, DateTimeOffset StartsAt, DateTimeOffset EndsAt);

    [Fact]
    public async Task Winter_day_full_grid()
    {
        var tenant = await _data.CreateTenantAsync();
        await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        using var client = fixture.Factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal(WinterFullGrid(), slots.Select(s => s.StartsAt).ToList());
        Assert.All(slots, s => Assert.Equal(s.StartsAt.AddMinutes(30), s.EndsAt));
        Assert.All(slots, s => Assert.Equal("A", s.BayName));
    }

    [Fact]
    public async Task Summer_day_shifts_with_dst()
    {
        var tenant = await _data.CreateTenantAsync();
        await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        using var client = fixture.Factory.CreateClient();

        var slots = await GetSlotsAsync(client, Summer, service.Id, tenant.Slug);

        Assert.Equal(SummerFullGrid(), slots.Select(s => s.StartsAt).ToList());
    }

    [Fact]
    public async Task Reservation_blocks_with_15_min_buffer_on_both_sides()
    {
        var tenant = await _data.CreateTenantAsync();
        var bay = await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        await _data.CreateReservationAsync(
            tenant.Id, bay.Id, service.Id,
            At(Winter, 9, 0).UtcDateTime, At(Winter, 9, 30).UtcDateTime,
            ReservationStatus.Confirmed);
        using var client = fixture.Factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal(
            new List<DateTimeOffset>
            {
                At(Winter, 7, 0), At(Winter, 7, 45),
                At(Winter, 9, 45), At(Winter, 10, 30), At(Winter, 11, 15), At(Winter, 12, 0),
                At(Winter, 12, 45), At(Winter, 13, 30), At(Winter, 14, 15), At(Winter, 15, 0),
                At(Winter, 15, 45), At(Winter, 16, 30),
            },
            slots.Select(s => s.StartsAt).ToList());
    }

    [Fact]
    public async Task Cancelled_reservation_does_not_block()
    {
        var tenant = await _data.CreateTenantAsync();
        var bay = await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        await _data.CreateReservationAsync(
            tenant.Id, bay.Id, service.Id,
            At(Winter, 9, 0).UtcDateTime, At(Winter, 9, 30).UtcDateTime,
            ReservationStatus.Cancelled);
        using var client = fixture.Factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal(WinterFullGrid(), slots.Select(s => s.StartsAt).ToList());
    }

    [Fact]
    public async Task Second_bay_offers_slots_when_first_is_full()
    {
        var tenant = await _data.CreateTenantAsync();
        var bayA = await _data.CreateBayAsync(tenant.Id, "A");
        var bayB = await _data.CreateBayAsync(tenant.Id, "B");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        await _data.CreateReservationAsync(
            tenant.Id, bayA.Id, service.Id,
            At(Winter, 7, 0).UtcDateTime, At(Winter, 17, 0).UtcDateTime,
            ReservationStatus.Confirmed);
        using var client = fixture.Factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal(WinterFullGrid(), slots.Select(s => s.StartsAt).ToList());
        Assert.All(slots, s => Assert.Equal("B", s.BayName));
        Assert.All(slots, s => Assert.Equal(bayB.Id, s.BayId));
    }

    [Fact]
    public async Task Tenant_opening_hours_are_used()
    {
        var tenant = await _data.CreateTenantAsync(new TimeOnly(9, 0), new TimeOnly(12, 0));
        await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        using var client = fixture.Factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal(
            new List<DateTimeOffset>
            {
                At(Winter, 8, 0), At(Winter, 8, 45), At(Winter, 9, 30), At(Winter, 10, 15),
            },
            slots.Select(s => s.StartsAt).ToList());
    }

    [Fact]
    public async Task Missing_opening_hours_fall_back_to_08_18()
    {
        var tenant = await _data.CreateTenantAsync(null, null);
        await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        using var client = fixture.Factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal(WinterFullGrid(), slots.Select(s => s.StartsAt).ToList());
    }

    [Fact]
    public async Task Same_day_cutoff_is_30_minutes_from_now()
    {
        var tenant = await _data.CreateTenantAsync(new TimeOnly(0, 0), new TimeOnly(23, 55));
        await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 15);
        using var client = fixture.Factory.CreateClient();

        // Real clock, no TimeProvider. The request date must be "today in Belgrade".
        var before = DateTime.UtcNow;
        var beforeBelgrade = TimeZoneInfo.ConvertTimeFromUtc(before, TimeZoneInfo.FindSystemTimeZoneById("Europe/Belgrade"));
        var minutesOfDay = beforeBelgrade.Hour * 60 + beforeBelgrade.Minute;
        // Too close to midnight: the server may see another day, or there may be no room left.
        if (minutesOfDay >= 23 * 60 || minutesOfDay < 2)
            Assert.Skip("too close to Belgrade midnight");

        var slots = await GetSlotsAsync(client, DateOnly.FromDateTime(beforeBelgrade), service.Id, tenant.Slug);
        var after = DateTime.UtcNow;

        Assert.NotEmpty(slots);
        Assert.All(slots, s => Assert.True(s.StartsAt.UtcDateTime >= before.AddMinutes(30)));
        Assert.All(slots, s =>
        {
            var start = s.StartsAt.UtcDateTime;
            Assert.Equal(0, start.Second);
            Assert.Equal(0, start.Millisecond);
            Assert.Equal(0, start.Minute % 5);
        });
        Assert.True(slots[0].StartsAt.UtcDateTime <= RoundUpTo5Minutes(after.AddMinutes(30)));
    }

    [Fact]
    public async Task Inactive_bay_is_ignored()
    {
        var tenant = await _data.CreateTenantAsync();
        await _data.CreateBayAsync(tenant.Id, "A", isActive: false);
        var bayB = await _data.CreateBayAsync(tenant.Id, "B");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        using var client = fixture.Factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal(WinterFullGrid(), slots.Select(s => s.StartsAt).ToList());
        Assert.All(slots, s => Assert.Equal("B", s.BayName));
        Assert.All(slots, s => Assert.Equal(bayB.Id, s.BayId));
    }

    [Fact]
    public async Task Unknown_tenant_returns_404()
    {
        using var client = fixture.Factory.CreateClient();

        var response = await GetAvailabilityAsync(client, Winter, Guid.NewGuid(), "does-not-exist");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Inactive_service_returns_404()
    {
        var tenant = await _data.CreateTenantAsync();
        await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30, isActive: false);
        using var client = fixture.Factory.CreateClient();

        var response = await GetAvailabilityAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task No_active_bays_returns_empty_list()
    {
        var tenant = await _data.CreateTenantAsync();
        await _data.CreateBayAsync(tenant.Id, "A", isActive: false);
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        using var client = fixture.Factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Empty(slots);
    }

    // ---- weekdays -------------------------------------------------------------------

    // 2030-01-14 is a Monday.
    [Fact]
    public async Task Every_weekday_uses_its_own_hours()
    {
        var tenant = await _data.CreateTenantAsync();
        await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        // Day d opens at (7 + d):00 and stays open for one hour.
        for (var day = 1; day <= 7; day++)
            await SetHoursAsync(tenant.Id, day, new TimeOnly(7 + day, 0), new TimeOnly(8 + day, 0));
        using var client = fixture.Factory.CreateClient();

        for (var day = 1; day <= 7; day++)
        {
            var date = new DateOnly(2030, 1, 13 + day);

            var slots = await GetSlotsAsync(client, date, service.Id, tenant.Slug);

            Assert.Equal([At(date, 6 + day, 0)], slots.Select(s => s.StartsAt));
        }
    }

    [Fact]
    public async Task A_closed_day_has_no_slots_and_the_other_days_are_unchanged()
    {
        var tenant = await _data.CreateTenantAsync();
        await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        // Winter is a Tuesday.
        await SetHoursAsync(tenant.Id, 2, null, null);
        using var client = fixture.Factory.CreateClient();

        Assert.Empty(await GetSlotsAsync(client, Winter, service.Id, tenant.Slug));
        Assert.Equal(13, (await GetSlotsAsync(client, Winter.AddDays(1), service.Id, tenant.Slug)).Count);
    }

    // The clocks change on Sunday 2030-03-31 (02:00 to 03:00) and 2030-10-27.
    [Theory]
    [InlineData("2030-03-24", "08:00", "09:00", "2030-03-24T07:00:00Z")]
    [InlineData("2030-03-31", "08:00", "09:00", "2030-03-31T06:00:00Z")]
    [InlineData("2030-10-20", "08:00", "09:00", "2030-10-20T06:00:00Z")]
    [InlineData("2030-10-27", "08:00", "09:00", "2030-10-27T07:00:00Z")]
    // 02:00 does not exist that day: the wash opens at 03:00 and closes at 04:00.
    [InlineData("2030-03-31", "02:00", "04:00", "2030-03-31T01:00:00Z")]
    // Both times are skipped: nothing to offer.
    [InlineData("2030-03-31", "02:00", "02:30", null)]
    public async Task Days_of_a_clock_change(string day, string opens, string closes, string? first)
    {
        var tenant = await _data.CreateTenantAsync();
        await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        await SetHoursAsync(tenant.Id, 7, TimeOnly.Parse(opens), TimeOnly.Parse(closes));
        using var client = fixture.Factory.CreateClient();

        var slots = await GetSlotsAsync(client, DateOnly.Parse(day), service.Id, tenant.Slug);

        Assert.Equal(
            first is null ? [] : [DateTimeOffset.Parse(first)],
            slots.Select(s => s.StartsAt).ToList());
    }

    // ---- washes in progress ---------------------------------------------------------

    // The server's clock: Winter at 10:00 in Belgrade, so today's first slot is 09:30Z.
    private static readonly DateTimeOffset Now = At(Winter, 9, 0);

    [Fact]
    public async Task A_running_wash_blocks_its_bay_for_the_service_and_the_extras()
    {
        var (tenant, bay, service) = await ArrangeWashAsync();
        // 30 + 60 minutes from 08:50Z: until 10:20Z, plus the 15 minute buffer.
        await _data.CreateWashAsync(tenant.Id, bay.Id, service.Id, At(Winter, 8, 50), extraMinutes: [45, 15]);
        using var factory = FixedClock.Factory(fixture, Now);
        using var client = factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal(At(Winter, 10, 35), slots[0].StartsAt);
    }

    [Fact]
    public async Task A_running_wash_does_not_block_another_bay()
    {
        var (tenant, bay, service) = await ArrangeWashAsync();
        var other = await _data.CreateBayAsync(tenant.Id, "B");
        await _data.CreateWashAsync(tenant.Id, bay.Id, service.Id, At(Winter, 8, 50), extraMinutes: [60]);
        using var factory = FixedClock.Factory(fixture, Now);
        using var client = factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal((At(Winter, 9, 30), other.Id), (slots[0].StartsAt, slots[0].BayId));
    }

    [Fact]
    public async Task A_wash_forgotten_yesterday_blocks_neither_today_nor_later_days()
    {
        var (tenant, bay, service) = await ArrangeWashAsync();
        await _data.CreateWashAsync(tenant.Id, bay.Id, service.Id, At(Winter.AddDays(-1), 9, 0));
        using var factory = FixedClock.Factory(fixture, Now);
        using var client = factory.CreateClient();

        var today = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);
        var tomorrow = await GetSlotsAsync(client, Winter.AddDays(1), service.Id, tenant.Slug);

        Assert.Equal(At(Winter, 9, 30), today[0].StartsAt);
        Assert.Equal(13, tomorrow.Count);
        Assert.Equal(At(Winter.AddDays(1), 7, 0), tomorrow[0].StartsAt);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task A_completed_or_voided_wash_does_not_block(bool completed, bool voided)
    {
        var (tenant, bay, service) = await ArrangeWashAsync();
        await _data.CreateWashAsync(
            tenant.Id, bay.Id, service.Id, At(Winter, 8, 50),
            completed: completed, voided: voided, extraMinutes: [60]);
        using var factory = FixedClock.Factory(fixture, Now);
        using var client = factory.CreateClient();

        var slots = await GetSlotsAsync(client, Winter, service.Id, tenant.Slug);

        Assert.Equal(At(Winter, 9, 30), slots[0].StartsAt);
    }

    private async Task<(Tenant Tenant, Bay Bay, Service Service)> ArrangeWashAsync()
    {
        var tenant = await _data.CreateTenantAsync();
        var bay = await _data.CreateBayAsync(tenant.Id, "A");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        return (tenant, bay, service);
    }

    private Task SetHoursAsync(Guid tenantId, int day, TimeOnly? opens, TimeOnly? closes) =>
        _data.SetOpeningHoursAsync(tenantId, day, opens, closes);

    private static DateTimeOffset At(DateOnly date, int hour, int minute) =>
        new(date.Year, date.Month, date.Day, hour, minute, 0, TimeSpan.Zero);

    // Winter 08:00–18:00 Belgrade = 07:00Z–17:00Z; 30 min service, 45 min step (30 + 15 buffer).
    private static List<DateTimeOffset> WinterFullGrid() =>
    [
        At(Winter, 7, 0), At(Winter, 7, 45), At(Winter, 8, 30), At(Winter, 9, 15),
        At(Winter, 10, 0), At(Winter, 10, 45), At(Winter, 11, 30), At(Winter, 12, 15),
        At(Winter, 13, 0), At(Winter, 13, 45), At(Winter, 14, 30), At(Winter, 15, 15),
        At(Winter, 16, 0),
    ];

    // Summer 08:00–18:00 Belgrade = 06:00Z–16:00Z, so the whole grid shifts 1 h earlier.
    private static List<DateTimeOffset> SummerFullGrid() =>
    [
        At(Summer, 6, 0), At(Summer, 6, 45), At(Summer, 7, 30), At(Summer, 8, 15),
        At(Summer, 9, 0), At(Summer, 9, 45), At(Summer, 10, 30), At(Summer, 11, 15),
        At(Summer, 12, 0), At(Summer, 12, 45), At(Summer, 13, 30), At(Summer, 14, 15),
        At(Summer, 15, 0),
    ];

    // Same rounding as RoundUpTo5Minutes in ReservationsController: up, never down.
    private static DateTime RoundUpTo5Minutes(DateTime dt)
    {
        var flooredToMinute = new DateTime(dt.Year, dt.Month, dt.Day, dt.Hour, dt.Minute, 0, DateTimeKind.Utc);
        if (dt.Second == 0 && dt.Millisecond == 0 && flooredToMinute.Minute % 5 == 0)
            return flooredToMinute;

        var remainder = flooredToMinute.Minute % 5;
        return flooredToMinute.AddMinutes(remainder == 0 ? 5 : 5 - remainder);
    }

    private static Task<HttpResponseMessage> GetAvailabilityAsync(
        HttpClient client, DateOnly date, Guid serviceId, string tenantSlug) =>
        client.GetAsync(
            $"/availability?date={date:yyyy-MM-dd}&serviceId={serviceId}&tenantSlug={tenantSlug}",
            TestContext.Current.CancellationToken);

    private static async Task<List<Slot>> GetSlotsAsync(
        HttpClient client, DateOnly date, Guid serviceId, string tenantSlug)
    {
        var response = await GetAvailabilityAsync(client, date, serviceId, tenantSlug);
        response.EnsureSuccessStatusCode();
        var slots = await response.Content.ReadFromJsonAsync<List<Slot>>(TestContext.Current.CancellationToken);
        return slots!;
    }
}
