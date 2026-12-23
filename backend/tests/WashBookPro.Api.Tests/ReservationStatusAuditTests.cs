using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;
using static WashBookPro.Api.Tests.Infrastructure.WashScenario;

namespace WashBookPro.Api.Tests;

// Status changes of a reservation outside a wash (ADR-032), their audit rows, and
// the phone reservation.
[Collection(ApiCollection.Name)]
public sealed class ReservationStatusAuditTests(PostgresFixture fixture)
{
    private const string NoShow = "no-show";
    private const string Delete = "delete";
    private const string Cancel = "cancel";
    private const string Confirm = "confirm";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly DateTime PastStart = new(2020, 1, 15, 9, 0, 0, DateTimeKind.Utc);

    // The server's clock on the day of PastStart, three hours later: a worker may change
    // only today's reservations, and only online bookings inside opening hours succeed.
    private sealed class SameDayClock : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(PastStart.AddHours(3));
    }

    private Task<WashScenario> CreateOnThatDayAsync() => CreateAsync(
        fixture,
        fixture.Factory.WithWebHostBuilder(b =>
            b.ConfigureTestServices(x => x.AddSingleton<TimeProvider>(new SameDayClock()))));

    [Theory]
    [InlineData(NoShow, ReservationStatus.Pending, ReservationStatus.NoShow)]
    [InlineData(NoShow, ReservationStatus.Confirmed, ReservationStatus.NoShow)]
    [InlineData(Delete, ReservationStatus.Pending, ReservationStatus.Cancelled)]
    [InlineData(Delete, ReservationStatus.Confirmed, ReservationStatus.Cancelled)]
    [InlineData(Cancel, ReservationStatus.Pending, ReservationStatus.Cancelled)]
    [InlineData(Cancel, ReservationStatus.Confirmed, ReservationStatus.Cancelled)]
    [InlineData(Confirm, ReservationStatus.Pending, ReservationStatus.Confirmed)]
    public async Task A_change_writes_one_row_and_a_repeat_none(
        string action, ReservationStatus from, ReservationStatus to)
    {
        using var s = await CreateOnThatDayAsync();
        var reservation = await PastAsync(s, from);

        var first = await ActAsync(s, action, reservation.Id);
        var repeat = await ActAsync(s, action, reservation.Id);

        Assert.Equal(HttpStatusCode.NoContent, first.StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, repeat.StatusCode);
        Assert.Equal(to, await s.StatusOfAsync(reservation));
        AssertRow(Assert.Single(await s.AuditAsync()), s, reservation.Id, from, to, s.WorkerId);
    }

    [Fact]
    public async Task No_pin_is_needed_and_the_actor_is_then_the_account()
    {
        using var s = await CreateAsync(fixture, role: "Owner");
        var reservation = await PastAsync(s);
        s.UseStaffToken();

        var response = await ActAsync(s, NoShow, reservation.Id);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        AssertRow(
            Assert.Single(await s.AuditAsync()), s, reservation.Id,
            ReservationStatus.Confirmed, ReservationStatus.NoShow, workerId: null);
    }

    [Theory]
    [InlineData(NoShow, ReservationStatus.InProgress, 409, "Pranje je već u toku.")]
    [InlineData(NoShow, ReservationStatus.Completed, 409, "Rezervacija je već završena.")]
    [InlineData(NoShow, ReservationStatus.Cancelled, 409, "Rezervacija je otkazana.")]
    [InlineData(Delete, ReservationStatus.InProgress, 409, "Pranje je već u toku.")]
    [InlineData(Delete, ReservationStatus.Completed, 400, null)]
    [InlineData(Delete, ReservationStatus.NoShow, 409, "Rezervacija je označena kao „nije došao“.")]
    [InlineData(Cancel, ReservationStatus.InProgress, 409, "Pranje je već u toku.")]
    [InlineData(Cancel, ReservationStatus.Completed, 400, null)]
    [InlineData(Cancel, ReservationStatus.NoShow, 409, "Rezervacija je označena kao „nije došao“.")]
    [InlineData(Confirm, ReservationStatus.InProgress, 409, "Pranje je već u toku.")]
    [InlineData(Confirm, ReservationStatus.Completed, 400, null)]
    [InlineData(Confirm, ReservationStatus.Cancelled, 409, "Rezervacija je otkazana.")]
    [InlineData(Confirm, ReservationStatus.NoShow, 409, "Rezervacija je označena kao „nije došao“.")]
    public async Task A_refused_change_writes_nothing(
        string action, ReservationStatus from, int status, string? error)
    {
        using var s = await CreateAsync(fixture);
        var reservation = await PastAsync(s, from);

        var response = await ActAsync(s, action, reservation.Id);

        Assert.Equal(status, (int)response.StatusCode);
        if (error is not null) Assert.Equal(error, (await JsonAsync(response)).GetProperty("error").GetString());
        Assert.Equal(from, await s.StatusOfAsync(reservation));
        Assert.Empty(await s.AuditAsync());
    }

    [Theory]
    [InlineData(0)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(5)]
    [InlineData(99)]
    public async Task Patch_cannot_set_other_statuses(int target)
    {
        using var s = await CreateAsync(fixture);
        var reservation = await PastAsync(s);

        var response = await PatchAsync(s, reservation.Id, target);

        await AssertErrorAsync(response, HttpStatusCode.BadRequest, "Ovaj status ne može da se postavi.");
        Assert.Equal(ReservationStatus.Confirmed, await s.StatusOfAsync(reservation));
        Assert.Empty(await s.AuditAsync());
    }

    [Fact]
    public async Task No_show_before_the_start_is_409()
    {
        using var s = await CreateAsync(fixture);
        var reservation = await s.ReserveAsync();

        var response = await ActAsync(s, NoShow, reservation.Id);

        await AssertErrorAsync(response, HttpStatusCode.Conflict, "Termin još nije počeo.");
        Assert.Equal(ReservationStatus.Confirmed, await s.StatusOfAsync(reservation));
        Assert.Empty(await s.AuditAsync());
    }

    [Theory]
    [InlineData("Worker")]
    [InlineData("Owner")]
    public async Task Another_tenants_reservation_is_404_whatever_is_asked(string role)
    {
        using var a = await CreateAsync(fixture, role: role);
        using var b = await CreateAsync(fixture);
        var foreign = await PastAsync(b);

        foreach (var id in new[] { foreign.Id, Guid.NewGuid() })
        {
            Assert.Equal(HttpStatusCode.NotFound, (await ActAsync(a, NoShow, id)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await ActAsync(a, Delete, id)).StatusCode);
            foreach (var target in new[] { 1, 3, 4, 99 })
                Assert.Equal(HttpStatusCode.NotFound, (await PatchAsync(a, id, target)).StatusCode);
        }

        Assert.Equal(ReservationStatus.Confirmed, await b.StatusOfAsync(foreign));
        Assert.Empty(await a.AuditAsync());
        Assert.Empty(await b.AuditAsync());
    }

    [Theory]
    [InlineData(Delete)]
    [InlineData(Cancel)]
    [InlineData(NoShow)]
    public async Task A_cancelled_or_no_show_slot_can_be_booked_again(string action)
    {
        using var s = await CreateOnThatDayAsync();
        var reservation = await PastAsync(s);
        var booking = Booking(s, PastStart, email: "kupac@tests.local");
        booking["tenantSlug"] = s.Tenant.Slug;
        // Online booking is refused for a slot about to start: it is asked an hour before.
        using var early = FixedClock.Factory(fixture, new DateTimeOffset(PastStart.AddHours(-1)));
        using var online = early.CreateClient();

        var taken = await online.PostAsJsonAsync("/reservations", booking, Ct);
        await ActAsync(s, action, reservation.Id);
        var free = await online.PostAsJsonAsync("/reservations", booking, Ct);

        Assert.Equal(HttpStatusCode.Conflict, taken.StatusCode);
        Assert.Equal(HttpStatusCode.Created, free.StatusCode);
    }

    [Theory]
    [InlineData(Delete)]
    [InlineData(NoShow)]
    public async Task Parallel_status_change_and_wash_start_end_in_one_state(string action)
    {
        using var s = await CreateOnThatDayAsync();
        for (var i = 0; i < 8; i++)
        {
            var reservation = await PastAsync(s);

            var change = ActAsync(s, action, reservation.Id);
            var start = s.StartAsync(s.StartBody(reservationId: reservation.Id));
            await Task.WhenAll(change, start);

            var washes = (await s.WashesAsync()).Count(w => w.ReservationId == reservation.Id);
            var rows = (await s.AuditAsync()).Count(r => r.EntityId == reservation.Id);
            var status = await s.StatusOfAsync(reservation);
            Assert.Equal(1, rows);
            if ((await start).StatusCode == HttpStatusCode.Created)
            {
                Assert.Equal(HttpStatusCode.Conflict, (await change).StatusCode);
                Assert.Equal(ReservationStatus.InProgress, status);
                Assert.Equal(1, washes);
            }
            else
            {
                Assert.Equal(HttpStatusCode.Conflict, (await start).StatusCode);
                Assert.Equal(HttpStatusCode.NoContent, (await change).StatusCode);
                Assert.Equal(action == Delete ? ReservationStatus.Cancelled : ReservationStatus.NoShow, status);
                Assert.Equal(0, washes);
            }
        }
    }

    // ---- POST /reservations/walk-in (phone reservation) -----------------------------

    [Theory]
    [InlineData("missing")]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("  ")]
    public async Task Phone_reservation_without_an_email_sends_nothing(string? email)
    {
        using var s = await CreateAsync(fixture);
        var body = Booking(s, PastStart, email);
        if (email == "missing") body.Remove("customerEmail");

        var response = await s.Client.PostAsJsonAsync("/reservations/walk-in", body, Ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.False((await JsonAsync(response)).GetProperty("emailSent").GetBoolean());
        Assert.DoesNotContain(fixture.Email.Sent, e => e.TenantName == s.Tenant.Name);
        var stored = await s.QueryAsync(db =>
            db.Customers.IgnoreQueryFilters().SingleAsync(c => c.TenantId == s.Tenant.Id, Ct));
        Assert.Null(stored.Email);
    }

    [Fact]
    public async Task Phone_reservation_with_an_email_sends_the_confirmation()
    {
        using var s = await CreateAsync(fixture);

        var response = await s.Client.PostAsJsonAsync(
            "/reservations/walk-in", Booking(s, PastStart, "kupac@tests.local"), Ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.True((await JsonAsync(response)).GetProperty("emailSent").GetBoolean());
        var sent = Assert.Single(fixture.Email.Sent, e => e.TenantName == s.Tenant.Name);
        Assert.Equal("kupac@tests.local", sent.ToEmail);
    }

    [Fact]
    public async Task Email_is_validated_when_given_and_required_for_public_booking()
    {
        using var s = await CreateAsync(fixture);
        var invalid = await s.Client.PostAsJsonAsync(
            "/reservations/walk-in", Booking(s, PastStart, "nije-adresa"), Ct);
        var publicBooking = Booking(s, PastStart, email: null);
        publicBooking["tenantSlug"] = s.Tenant.Slug;
        var withoutEmail = await s.Client.PostAsJsonAsync("/reservations", publicBooking, Ct);

        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, withoutEmail.StatusCode);
    }

    [Fact]
    public async Task List_returns_the_plate_number()
    {
        using var s = await CreateAsync(fixture);
        var reservation = await s.ReserveAsync();
        await s.ExecuteAsync(db =>
            db.Reservations.IgnoreQueryFilters().Single(r => r.Id == reservation.Id).PlateNumber = "BG123AA");

        var list = await s.Client.GetFromJsonAsync<JsonElement>("/reservations?date=2030-01-15", Ct);

        Assert.Equal("BG123AA", Assert.Single(list.EnumerateArray()).GetProperty("plateNumber").GetString());
    }

    // ---- helpers --------------------------------------------------------------------

    private static Task<Reservation> PastAsync(
        WashScenario s, ReservationStatus status = ReservationStatus.Confirmed) =>
        s.Data.CreateReservationAsync(
            s.Tenant.Id, s.Bay.Id, s.Service.Id, PastStart, PastStart.AddMinutes(30), status);

    private static Dictionary<string, object?> Booking(WashScenario s, DateTime startsAt, string? email) => new()
    {
        ["serviceId"] = s.Service.Id,
        ["bayId"] = s.Bay.Id,
        ["startsAt"] = startsAt,
        ["customerName"] = "Test Customer",
        ["customerPhone"] = "06" + Random.Shared.Next(10_000_000, 100_000_000),
        ["customerEmail"] = email,
    };

    private static Task<HttpResponseMessage> ActAsync(WashScenario s, string action, Guid id) => action switch
    {
        NoShow => s.Client.PostAsync($"/reservations/{id}/no-show", null, Ct),
        Delete => s.Client.DeleteAsync($"/reservations/{id}", Ct),
        Cancel => PatchAsync(s, id, (int)ReservationStatus.Cancelled),
        _ => PatchAsync(s, id, (int)ReservationStatus.Confirmed),
    };

    private static Task<HttpResponseMessage> PatchAsync(WashScenario s, Guid id, int status) =>
        s.Client.PatchAsJsonAsync($"/reservations/{id}/status", new { status }, Ct);

    private static void AssertRow(
        AuditLog row, WashScenario s, Guid id, ReservationStatus from, ReservationStatus to, Guid? workerId)
    {
        Assert.Equal(s.Tenant.Id, row.TenantId);
        Assert.Equal("Reservation", row.EntityType);
        Assert.Equal(id, row.EntityId);
        Assert.Equal("reservation.status", row.Action);
        Assert.Equal(workerId, row.ActorWorkerId);
        Assert.Equal(s.UserId, row.ActorUserId);
        Assert.Equal((int)from, JsonDocument.Parse(row.OldValue!).RootElement.GetProperty("status").GetInt32());
        Assert.Equal((int)to, JsonDocument.Parse(row.NewValue!).RootElement.GetProperty("status").GetInt32());
    }
}
