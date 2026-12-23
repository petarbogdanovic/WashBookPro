using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;
using static WashBookPro.Api.Tests.Infrastructure.WashScenario;

namespace WashBookPro.Api.Tests;

// Opening hours per weekday, what online booking refuses, the day of a reservation and
// the limits of a service.
[Collection(ApiCollection.Name)]
public sealed class OpeningHoursTests(PostgresFixture fixture)
{
    private const string AllDaysError = "Pošaljite svih sedam dana, svaki tačno jednom.";
    private const string BothTimesError = "Unesite i početak i kraj radnog vremena, ili nijedno za neradan dan.";
    private const string TimeFormatError = "Vreme unesite u formatu HH:mm, na svakih pet minuta.";
    private const string TimeOrderError = "Početak radnog vremena mora biti pre kraja.";
    private const string PastDayError = "Rezervaciju iz prošlih dana može da otkaže ili označi samo vlasnik.";
    private const string NotTodayError = "Pranje može da se započne samo iz rezervacije za današnji dan.";
    private const string PriceError = "Unesite ispravnu cenu (od 0 do 1.000.000, najviše dve decimale).";
    private const string DurationError = "Trajanje mora biti od 5 do 720 minuta.";
    private const string Url = "/tenant/opening-hours";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public sealed record Item(int Day, string? OpensAt, string? ClosesAt);

    // ---- GET and PUT ----------------------------------------------------------------

    [Fact]
    public async Task Without_rows_every_day_has_the_tenants_hours()
    {
        using var s = await OwnerAsync();

        Assert.Equal(Week("08:00", "18:00"), await GetWeekAsync(s));
    }

    [Theory]
    [InlineData(9, 17, "09:00", "17:00")]
    [InlineData(null, null, "08:00", "18:00")]
    public async Task The_fallback_is_the_tenants_times_then_08_18(int? opens, int? closes, string from, string to)
    {
        using var s = await OwnerAsync();
        await s.ExecuteAsync(db =>
        {
            var tenant = db.Tenants.Single(t => t.Id == s.Tenant.Id);
            tenant.OpeningTime = opens is { } o ? new TimeOnly(o, 0) : null;
            tenant.ClosingTime = closes is { } c ? new TimeOnly(c, 0) : null;
        });

        Assert.Equal(Week(from, to), await GetWeekAsync(s));
    }

    [Fact]
    public async Task A_saved_week_replaces_the_old_one_and_is_public_by_slug()
    {
        using var s = await OwnerAsync();
        var week = Week("07:00", "19:05");
        week[5] = new Item(6, "09:00", "14:00");
        week[6] = new Item(7, null, null);

        var first = await s.Client.PutAsJsonAsync(Url, Week("10:00", "11:00"), Ct);
        // The order of the days does not matter.
        var second = await s.Client.PutAsJsonAsync(Url, week.AsEnumerable().Reverse(), Ct);

        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        Assert.Equal(week, await second.Content.ReadFromJsonAsync<List<Item>>(Ct));
        Assert.Equal(week, await GetWeekAsync(s));
        Assert.Equal(7, await CountRowsAsync(s));

        using var client = fixture.Factory.CreateClient();
        var tenant = await client.GetFromJsonAsync<JsonElement>($"/tenants/by-slug/{s.Tenant.Slug}", Ct);
        Assert.Equal(
            ["id", "name", "slug", "address", "phone", "openingTime", "closingTime", "openingHours", "brandColor", "logoVersion"],
            tenant.EnumerateObject().Select(p => p.Name));
        Assert.Equal("08:00", tenant.GetProperty("openingTime").GetString());
        Assert.Equal("18:00", tenant.GetProperty("closingTime").GetString());
        Assert.Equal(
            week, tenant.GetProperty("openingHours").Deserialize<List<Item>>(JsonSerializerOptions.Web));
    }

    [Theory]
    [InlineData(1, "08:00", null, BothTimesError)]
    [InlineData(1, null, "18:00", BothTimesError)]
    [InlineData(1, "08:00", "08:00", TimeOrderError)]
    [InlineData(1, "18:00", "08:00", TimeOrderError)]
    [InlineData(1, "08:03", "18:00", TimeFormatError)]
    [InlineData(1, "08:00", "24:00", TimeFormatError)]
    [InlineData(1, "8:00", "18:00", TimeFormatError)]
    [InlineData(1, "08:00:00", "18:00", TimeFormatError)]
    [InlineData(1, "", "", TimeFormatError)]
    [InlineData(0, "08:00", "18:00", AllDaysError)]
    [InlineData(8, "08:00", "18:00", AllDaysError)]
    [InlineData(2, "08:00", "18:00", AllDaysError)]
    public async Task An_invalid_week_is_400_and_saves_nothing(int day, string? opens, string? closes, string error)
    {
        using var s = await OwnerAsync();
        var week = Week("09:00", "17:00");
        week[0] = new Item(day, opens, closes);

        await AssertErrorAsync(await s.Client.PutAsJsonAsync(Url, week, Ct), HttpStatusCode.BadRequest, error);

        Assert.Equal(0, await CountRowsAsync(s));
    }

    [Fact]
    public async Task A_week_without_seven_days_is_400()
    {
        using var s = await OwnerAsync();
        var six = Week("09:00", "17:00").Take(6).ToList();

        foreach (var body in new object[] { six, Array.Empty<Item>(), six.Append(null), six.Append(six[0]) })
            await AssertErrorAsync(
                await s.Client.PutAsJsonAsync(Url, body, Ct), HttpStatusCode.BadRequest, AllDaysError);

        Assert.Equal(HttpStatusCode.BadRequest, (await s.Client.PutAsJsonAsync(Url, new { }, Ct)).StatusCode);
        Assert.Equal(0, await CountRowsAsync(s));
    }

    [Fact]
    public async Task Parallel_saves_all_succeed_and_one_week_wins_whole()
    {
        using var s = await OwnerAsync();
        var weeks = Enumerable.Range(0, 10).Select(i => Week($"0{i % 9}:00", $"1{i % 9}:00")).ToList();

        // Twice: the first round inserts the rows, the second changes them.
        for (var round = 0; round < 2; round++)
        {
            var responses = await Task.WhenAll(weeks.Select(w => s.Client.PutAsJsonAsync(Url, w, Ct)));

            Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
            Assert.Equal(7, await CountRowsAsync(s));
            var stored = await GetWeekAsync(s);
            Assert.Contains(weeks, w => w.SequenceEqual(stored));
        }
    }

    [Fact]
    public async Task Only_the_owner_may_read_or_save_them()
    {
        using var s = await CreateAsync(fixture);
        using var anonymous = fixture.Factory.CreateClient();

        // The tablet with a PIN, then the worker's account.
        for (var i = 0; i < 2; i++)
        {
            Assert.Equal(HttpStatusCode.Forbidden, (await s.Client.GetAsync(Url, Ct)).StatusCode);
            Assert.Equal(
                HttpStatusCode.Forbidden,
                (await s.Client.PutAsJsonAsync(Url, Week("09:00", "17:00"), Ct)).StatusCode);
            s.UseStaffToken();
        }

        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync(Url, Ct)).StatusCode);
        Assert.Equal(0, await CountRowsAsync(s));
    }

    [Fact]
    public async Task One_tenants_hours_are_never_anothers()
    {
        using var a = await OwnerAsync();
        using var b = await OwnerAsync();
        await a.Client.PutAsJsonAsync(Url, Week("06:00", "07:00"), Ct);
        var smuggled = $"{Url}?tenantId={b.Tenant.Id}&tenantSlug={b.Tenant.Slug}";

        Assert.Equal(Week("08:00", "18:00"), await GetWeekAsync(b));
        Assert.Equal(Week("06:00", "07:00"), await a.Client.GetFromJsonAsync<List<Item>>(smuggled, Ct));
        await a.Client.PutAsJsonAsync(smuggled, Week("05:00", "07:00"), Ct);

        Assert.Equal(0, await CountRowsAsync(b));
        Assert.Equal(Week("05:00", "07:00"), await GetWeekAsync(a));
    }

    // ---- online booking -------------------------------------------------------------

    // 2030-01-15 is a Tuesday; 08:00-18:00 in Belgrade is 07:00Z-17:00Z.
    [Theory]
    [InlineData("2030-01-15T07:00:00Z", HttpStatusCode.Created)]
    [InlineData("2030-01-15T16:30:00Z", HttpStatusCode.Created)]
    [InlineData("2030-01-15T06:55:00Z", HttpStatusCode.Conflict)]
    [InlineData("2030-01-15T16:35:00Z", HttpStatusCode.Conflict)]
    [InlineData("2030-01-15T22:00:00Z", HttpStatusCode.Conflict)]
    public async Task Online_booking_has_to_fit_inside_the_hours(string startsAt, HttpStatusCode expected)
    {
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var s = await CreateAsync(fixture, factory);

        var response = await BookAsync(s, s.Client, startsAt);

        Assert.Equal(expected, response.StatusCode);
    }

    [Fact]
    public async Task Online_booking_follows_the_weekday_and_refuses_a_closed_day()
    {
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var s = await CreateAsync(fixture, factory);
        await s.Data.SetOpeningHoursAsync(s.Tenant.Id, 2, null, null);
        await s.Data.SetOpeningHoursAsync(s.Tenant.Id, 3, new TimeOnly(19, 0), new TimeOnly(21, 0));

        var closed = await BookAsync(s, s.Client, "2030-01-15T09:00:00Z");
        var late = await BookAsync(s, s.Client, "2030-01-16T18:00:00Z");
        var morning = await BookAsync(s, s.Client, "2030-01-16T09:00:00Z");

        Assert.Equal(HttpStatusCode.Conflict, closed.StatusCode);
        Assert.Equal(HttpStatusCode.Created, late.StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, morning.StatusCode);
    }

    [Theory]
    [InlineData("2030-01-15T05:00:00Z")]
    [InlineData("2030-01-15T20:00:00Z")]
    public async Task A_phone_booking_may_be_outside_the_hours(string startsAt)
    {
        using var s = await CreateAsync(fixture);
        await s.Data.SetOpeningHoursAsync(s.Tenant.Id, 2, null, null);

        var response = await BookAsync(s, s.Client, startsAt, walkIn: true);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    // A 30 + 60 minute wash from 08:50Z runs until 10:20Z. The clock stands at 08:00Z, early
    // enough for every slot here to be bookable online.
    [Theory]
    [InlineData("2030-01-15T08:20:00Z", HttpStatusCode.Created)]
    [InlineData("2030-01-15T08:25:00Z", HttpStatusCode.Conflict)]
    [InlineData("2030-01-15T10:15:00Z", HttpStatusCode.Conflict)]
    [InlineData("2030-01-15T10:20:00Z", HttpStatusCode.Created)]
    public async Task Online_booking_cannot_overlap_a_running_wash(string startsAt, HttpStatusCode expected)
    {
        using var s = await CreateAsync(fixture);
        await s.Data.CreateWashAsync(
            s.Tenant.Id, s.Bay.Id, s.Service.Id, Utc("2030-01-15T08:50:00Z"), extraMinutes: [60]);
        using var factory = FixedClock.Factory(fixture, Utc("2030-01-15T08:00:00Z"));
        using var client = factory.CreateClient();

        var response = await BookAsync(s, client, startsAt);

        Assert.Equal(expected, response.StatusCode);
    }

    // Started at 07:00Z for 30 minutes and still running at 09:00Z.
    [Theory]
    [InlineData("2030-01-15T08:45:00Z", HttpStatusCode.Conflict)]
    [InlineData("2030-01-15T09:20:00Z", HttpStatusCode.Created)]
    public async Task A_late_wash_blocks_only_up_to_now(string startsAt, HttpStatusCode expected)
    {
        using var s = await CreateAsync(fixture);
        await s.Data.CreateWashAsync(s.Tenant.Id, s.Bay.Id, s.Service.Id, Utc("2030-01-15T07:00:00Z"));
        using var factory = FixedClock.Factory(fixture, Utc("2030-01-15T09:00:00Z"));
        using var client = factory.CreateClient();

        var response = await BookAsync(s, client, startsAt);

        Assert.Equal(expected, response.StatusCode);
    }

    [Fact]
    public async Task A_running_wash_stops_neither_another_bay_nor_a_phone_booking()
    {
        using var s = await CreateAsync(fixture);
        var other = await s.Data.CreateBayAsync(s.Tenant.Id, "Boks 2");
        await s.Data.CreateWashAsync(s.Tenant.Id, s.Bay.Id, s.Service.Id, Utc("2030-01-15T09:00:00Z"));
        using var factory = FixedClock.Factory(fixture, Utc("2030-01-15T09:00:00Z"));
        using var client = factory.CreateClient();

        var otherBay = await BookAsync(s, client, "2030-01-15T09:20:00Z", bayId: other.Id);
        var phone = await BookAsync(s, s.Client, "2030-01-15T09:00:00Z", walkIn: true);

        Assert.Equal(HttpStatusCode.Created, otherBay.StatusCode);
        Assert.Equal(HttpStatusCode.Created, phone.StatusCode);
    }

    // ---- the day of a reservation ---------------------------------------------------

    // 00:30 on 2030-01-16 in Belgrade, while UTC is still on the 15th.
    private static readonly DateTimeOffset AfterMidnight = Utc("2030-01-15T23:30:00Z");

    // 23:55 on the 15th and 00:05 on the 16th in Belgrade: both the 15th in UTC.
    private const string Yesterday = "2030-01-15T22:55:00Z";
    private const string Today = "2030-01-15T23:05:00Z";
    private const string Tomorrow = "2030-01-16T23:05:00Z";

    [Theory]
    [InlineData("delete")]
    [InlineData("cancel")]
    [InlineData("no-show")]
    public async Task Only_the_owner_cancels_or_marks_a_reservation_of_a_past_day(string action)
    {
        using var factory = FixedClock.Factory(fixture, AfterMidnight);
        using var s = await CreateAsync(fixture, factory);
        var yesterday = await ReserveAtAsync(s, Yesterday);
        var today = await ReserveAtAsync(s, Today);

        await AssertErrorAsync(await ActAsync(s, action, yesterday.Id), HttpStatusCode.Conflict, PastDayError);
        Assert.Equal(ReservationStatus.Confirmed, await s.StatusOfAsync(yesterday));
        Assert.Empty(await s.AuditAsync());
        Assert.Equal(HttpStatusCode.NoContent, (await ActAsync(s, action, today.Id)).StatusCode);

        using var owner = await CreateAsync(fixture, factory, role: "Owner");
        var old = await ReserveAtAsync(owner, Yesterday);
        owner.UseStaffToken();

        Assert.Equal(HttpStatusCode.NoContent, (await ActAsync(owner, action, old.Id)).StatusCode);
        Assert.NotEqual(ReservationStatus.Confirmed, await owner.StatusOfAsync(old));
    }

    [Fact]
    public async Task A_worker_may_repeat_a_cancellation_of_a_past_day()
    {
        using var factory = FixedClock.Factory(fixture, AfterMidnight);
        using var s = await CreateAsync(fixture, factory);
        var cancelled = await ReserveAtAsync(s, Yesterday, ReservationStatus.Cancelled);

        Assert.Equal(HttpStatusCode.NoContent, (await ActAsync(s, "delete", cancelled.Id)).StatusCode);
    }

    [Theory]
    [InlineData("Worker", Yesterday, false)]
    [InlineData("Worker", Today, true)]
    [InlineData("Worker", Tomorrow, false)]
    [InlineData("Owner", Yesterday, false)]
    [InlineData("Owner", Today, true)]
    [InlineData("Owner", Tomorrow, false)]
    public async Task A_wash_starts_only_from_todays_reservation(string role, string startsAt, bool allowed)
    {
        using var factory = FixedClock.Factory(fixture, AfterMidnight);
        using var s = await CreateAsync(fixture, factory, role);
        var reservation = await ReserveAtAsync(s, startsAt);

        var response = await s.StartAsync(s.StartBody(reservationId: reservation.Id));

        if (allowed)
        {
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            return;
        }

        await AssertErrorAsync(response, HttpStatusCode.Conflict, NotTodayError);
        Assert.Equal(ReservationStatus.Confirmed, await s.StatusOfAsync(reservation));
        Assert.Empty(await s.WashesAsync());
        Assert.Empty(await s.AuditAsync());
    }

    // ---- service price and duration -------------------------------------------------

    [Theory]
    [InlineData(0, 5, null)]
    [InlineData(1000000, 720, null)]
    [InlineData(999999.99, 30, null)]
    [InlineData(-0.01, 30, PriceError)]
    [InlineData(1000000.01, 30, PriceError)]
    [InlineData(1.001, 30, PriceError)]
    [InlineData(100, 4, DurationError)]
    [InlineData(100, 721, DurationError)]
    [InlineData(100, 0, DurationError)]
    [InlineData(100, -30, DurationError)]
    public async Task A_service_keeps_price_and_duration_within_limits(double price, int minutes, string? error)
    {
        using var s = await OwnerAsync();

        var created = await s.Client.PostAsJsonAsync("/services", new
        {
            name = "Nova",
            vehicleCategory = "Car",
            serviceType = "Basic",
            durationMinutes = minutes,
            priceRsd = (decimal)price,
        }, Ct);
        var updated = await s.Client.PatchAsJsonAsync(
            $"/services/{s.Service.Id}", new { durationMinutes = minutes, priceRsd = (decimal)price }, Ct);

        var services = await s.QueryAsync(db =>
            db.Services.IgnoreQueryFilters().Where(x => x.TenantId == s.Tenant.Id).ToListAsync(Ct));
        var existing = services.Single(x => x.Id == s.Service.Id);
        if (error is null)
        {
            Assert.Equal(HttpStatusCode.Created, created.StatusCode);
            Assert.Equal(HttpStatusCode.OK, updated.StatusCode);
            Assert.Equal((minutes, (decimal)price), (existing.DurationMinutes, existing.PriceRsd));
            return;
        }

        await AssertErrorAsync(created, HttpStatusCode.BadRequest, error);
        await AssertErrorAsync(updated, HttpStatusCode.BadRequest, error);
        Assert.Single(services);
        Assert.Equal((30, 1000m), (existing.DurationMinutes, existing.PriceRsd));
    }

    // ---- helpers --------------------------------------------------------------------

    // Signed in with the account, not with a PIN.
    private async Task<WashScenario> OwnerAsync()
    {
        var scenario = await CreateAsync(fixture, role: "Owner");
        scenario.UseStaffToken();
        return scenario;
    }

    private static List<Item> Week(string opens, string closes) =>
        Enumerable.Range(1, 7).Select(day => new Item(day, opens, closes)).ToList();

    private static async Task<List<Item>> GetWeekAsync(WashScenario s) =>
        (await s.Client.GetFromJsonAsync<List<Item>>(Url, Ct))!;

    private static Task<int> CountRowsAsync(WashScenario s) => s.QueryAsync(db =>
        db.TenantOpeningHours.IgnoreQueryFilters().CountAsync(h => h.TenantId == s.Tenant.Id, Ct));

    private static DateTimeOffset Utc(string value) => DateTimeOffset.Parse(value);

    private static Task<HttpResponseMessage> BookAsync(
        WashScenario s, HttpClient client, string startsAt, bool walkIn = false, Guid? bayId = null) =>
        client.PostAsJsonAsync(walkIn ? "/reservations/walk-in" : "/reservations", new
        {
            tenantSlug = s.Tenant.Slug,
            serviceId = s.Service.Id,
            bayId = bayId ?? s.Bay.Id,
            startsAt,
            customerName = "Test Customer",
            customerPhone = "06" + Random.Shared.Next(10_000_000, 100_000_000),
            customerEmail = "customer@tests.local",
        }, Ct);

    private static Task<Reservation> ReserveAtAsync(
        WashScenario s, string startsAt, ReservationStatus status = ReservationStatus.Confirmed)
    {
        var start = Utc(startsAt).UtcDateTime;
        return s.Data.CreateReservationAsync(
            s.Tenant.Id, s.Bay.Id, s.Service.Id, start, start.AddMinutes(30), status);
    }

    private static Task<HttpResponseMessage> ActAsync(WashScenario s, string action, Guid id) => action switch
    {
        "no-show" => s.Client.PostAsync($"/reservations/{id}/no-show", null, Ct),
        "delete" => s.Client.DeleteAsync($"/reservations/{id}", Ct),
        _ => s.Client.PatchAsJsonAsync(
            $"/reservations/{id}/status", new { status = (int)ReservationStatus.Cancelled }, Ct),
    };
}
