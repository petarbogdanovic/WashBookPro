using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Common.Email;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

[Collection(ApiCollection.Name)]
public sealed class CreateReservationTests(PostgresFixture fixture)
{
    private static readonly DateOnly Date = new(2030, 1, 15);

    private const string Nine = "2030-01-15T09:00:00Z";
    private const string NineFifteen = "2030-01-15T09:15:00Z";
    private const string Nine30 = "2030-01-15T09:30:00Z";

    private readonly TestData _data = new(fixture);

    public sealed record CreateResponse(Guid Id, int Status, bool EmailSent);

    // ---- POST /reservations (customer) --------------------------------------------

    [Fact]
    public async Task Free_slot_returns_201_pending_customer()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var body = await ReadCreateResponseAsync(response);
        Assert.Equal((int)ReservationStatus.Confirmed, body.Status);
        Assert.True(body.EmailSent);

        var reservation = await _data.GetReservationAsync(body.Id);
        Assert.NotNull(reservation);
        Assert.Equal(ReservationStatus.Confirmed, reservation.Status);
        Assert.Equal(ReservationCreatedBy.Customer, reservation.CreatedBy);
        Assert.Equal(At(9, 0).UtcDateTime, reservation.StartsAt);
        Assert.Equal(At(9, 30).UtcDateTime, reservation.EndsAt);
    }

    [Fact]
    public async Task Same_slot_returns_409()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        await ExistingNineAsync(tenant, bayA, service);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task Partial_overlap_returns_409()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        await ExistingNineAsync(tenant, bayA, service);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, bayA.Id, NineFifteen));

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task Adjacent_slot_without_buffer_is_allowed()
    {
        // Creation intentionally has no buffer: the availability algorithm is the only buffer enforcer.
        var (tenant, bayA, _, service) = await ArrangeAsync();
        await ExistingNineAsync(tenant, bayA, service);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine30));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Fact]
    public async Task Same_time_other_bay_is_allowed()
    {
        var (tenant, bayA, bayB, service) = await ArrangeAsync();
        await ExistingNineAsync(tenant, bayA, service);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, bayB.Id, Nine));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Fact]
    public async Task Cancelled_reservation_does_not_conflict()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        await ExistingNineAsync(tenant, bayA, service, ReservationStatus.Cancelled);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Fact]
    public async Task Unknown_service_returns_404()
    {
        var (tenant, bayA, _, _) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, Guid.NewGuid(), bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Inactive_service_returns_404()
    {
        var (tenant, bayA, _, _) = await ArrangeAsync();
        var inactive = await _data.CreateServiceAsync(tenant.Id, 30, isActive: false);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, inactive.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Unknown_bay_returns_404()
    {
        var (tenant, _, _, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, Guid.NewGuid(), Nine));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Inactive_bay_returns_404()
    {
        var (tenant, _, _, service) = await ArrangeAsync();
        var inactive = await _data.CreateBayAsync(tenant.Id, "C", isActive: false);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, inactive.Id, Nine));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Unknown_tenant_returns_404()
    {
        var (_, bayA, _, service) = await ArrangeAsync();
        using var client = fixture.Factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody("does-not-exist", service.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Service_from_other_tenant_returns_404()
    {
        var (tenant, bayA, _, _) = await ArrangeAsync();
        var other = await _data.CreateTenantAsync();
        var otherService = await _data.CreateServiceAsync(other.Id, 30);
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, otherService.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task StartsAt_without_zone_returns_400()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(
            client, ReservationBody(tenant.Slug, service.Id, bayA.Id, "2030-01-15T09:00:00"));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task StartsAt_with_offset_is_stored_as_utc()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(
            client, ReservationBody(tenant.Slug, service.Id, bayA.Id, "2030-01-15T10:00:00+01:00"));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var body = await ReadCreateResponseAsync(response);
        var reservation = await _data.GetReservationAsync(body.Id);
        Assert.NotNull(reservation);
        Assert.Equal(At(9, 0).UtcDateTime, reservation.StartsAt);
    }

    [Fact]
    public async Task Email_rejected_returns_201_with_emailSent_false()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        fixture.Email.NextResult = false;
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var body = await ReadCreateResponseAsync(response);
        Assert.False(body.EmailSent);
    }

    [Fact]
    public async Task Email_exception_returns_201_with_emailSent_false()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        fixture.Email.ThrowNext = true;
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var body = await ReadCreateResponseAsync(response);
        Assert.False(body.EmailSent);
        Assert.NotNull(await _data.GetReservationAsync(body.Id));
    }

    // The real sender against a Resend that never answers: the booking answer waits
    // only as long as the client's timeout.
    [Fact]
    public async Task Email_that_times_out_returns_201_with_emailSent_false()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var factory = fixture.Factory.WithWebHostBuilder(b => b.ConfigureTestServices(services =>
        {
            services.AddSingleton<TimeProvider>(MovableClock.BeforeTestBookings());
            services.AddTransient<IEmailService, ResendEmailService>();
            services.AddHttpClient("Resend").ConfigurePrimaryHttpMessageHandler(() => new SilentHandler());
        }));
        using var client = factory.CreateClient();
        var configured = factory.Services.GetRequiredService<IHttpClientFactory>().CreateClient("Resend");
        Assert.Equal(TimeSpan.FromSeconds(8), configured.Timeout);

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var body = await ReadCreateResponseAsync(response);
        Assert.False(body.EmailSent);
        Assert.NotNull(await _data.GetReservationAsync(body.Id));
    }

    private sealed class SilentHandler : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request, CancellationToken cancellationToken)
        {
            await Task.Delay(Timeout.Infinite, cancellationToken);
            throw new InvalidOperationException("unreachable");
        }
    }

    [Fact]
    public async Task Missing_customer_name_returns_400()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();
        var body = ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine);
        body.Remove("customerName");

        var response = await PostReservationAsync(client, body);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    // ---- POST /reservations: a slot about to start ---------------------------------

    // Availability offers slots 30 minutes ahead, and 10 are left for filling in the form.
    [Theory]
    [InlineData("2030-01-15T09:00:00Z", "2030-01-15T09:20:00Z", HttpStatusCode.Created)]
    [InlineData("2030-01-15T09:00:00Z", "2030-01-15T09:19:59Z", HttpStatusCode.Conflict)]
    [InlineData("2030-01-15T09:00:00Z", "2030-01-15T09:00:00Z", HttpStatusCode.Conflict)]
    [InlineData("2030-01-15T09:00:00Z", "2030-01-15T08:00:00Z", HttpStatusCode.Conflict)]
    [InlineData("2030-01-16T09:00:00Z", "2030-01-15T09:00:00Z", HttpStatusCode.Conflict)]
    public async Task Online_booking_needs_twenty_minutes_of_notice(string now, string startsAt, HttpStatusCode expected)
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        var clock = new MovableClock(now);
        using var factory = clock.Factory(fixture);
        using var client = factory.CreateClient();

        var response = await PostReservationAsync(client, ReservationBody(tenant.Slug, service.Id, bayA.Id, startsAt));

        Assert.Equal(expected, response.StatusCode);
        if (expected == HttpStatusCode.Conflict)
        {
            Assert.Contains(
                "The selected time slot is no longer available",
                await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            Assert.Equal(0, await CountReservationsAsync(tenant));
        }
    }

    [Theory]
    [InlineData(10, HttpStatusCode.Created)]
    [InlineData(11, HttpStatusCode.Conflict)]
    public async Task The_first_offered_slot_can_be_booked_ten_minutes_later(int minutes, HttpStatusCode expected)
    {
        var (tenant, _, _, service) = await ArrangeAsync();
        var clock = new MovableClock("2030-01-15T09:00:00Z");
        using var factory = clock.Factory(fixture);
        using var client = factory.CreateClient();
        var slots = await client.GetFromJsonAsync<JsonElement>(
            $"/availability?tenantSlug={tenant.Slug}&serviceId={service.Id}&date=2030-01-15",
            TestContext.Current.CancellationToken);
        var first = slots[0];
        Assert.Equal("2030-01-15T09:30:00Z", first.GetProperty("startsAt").GetString());
        clock.Set($"2030-01-15T09:{minutes}:00Z");

        var response = await PostReservationAsync(client, ReservationBody(
            tenant.Slug, service.Id, first.GetProperty("bayId").GetGuid(), "2030-01-15T09:30:00Z"));

        Assert.Equal(expected, response.StatusCode);
    }

    [Fact]
    public async Task A_phone_booking_may_start_at_once_or_in_the_past()
    {
        var (tenant, bayA, bayB, service) = await ArrangeAsync();
        using var factory = new MovableClock("2030-01-15T09:00:00Z").Factory(fixture);
        using var client = factory.CreateClient();
        await AuthenticateAsWorkerAsync(client, tenant);

        var now = await PostWalkInAsync(client, WalkInBody(service.Id, bayA.Id, Nine));
        var past = await PostWalkInAsync(client, WalkInBody(service.Id, bayB.Id, "2030-01-14T09:00:00Z"));

        Assert.Equal(HttpStatusCode.Created, now.StatusCode);
        Assert.Equal(HttpStatusCode.Created, past.StatusCode);
    }

    // ---- POST /reservations: the name and the plate go into an email ---------------

    [Theory]
    [InlineData("Nagrada na evil.example/uzmi")]
    [InlineData("Kliknite http:evil")]
    [InlineData("pera@evil.example")]
    [InlineData("Posetite www.evil.example")]
    [InlineData("WWW.EVIL.EXAMPLE")]
    [InlineData("Nagrada na evil.com")]
    [InlineData("EVIL.RS")]
    [InlineData("награда.срб")]
    [InlineData("dr.Petar")]
    public async Task A_public_booking_with_a_link_in_the_name_is_400(string name)
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var client = fixture.Factory.CreateClient();
        var body = ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine);
        body["customerName"] = name;

        var response = await PostReservationAsync(client, body);

        await WashScenario.AssertErrorAsync(response, HttpStatusCode.BadRequest, LinkInNameError);
        Assert.Equal(0, await CountReservationsAsync(tenant));
        Assert.DoesNotContain(fixture.Email.Sent, e => e.TenantName == tenant.Name);
    }

    [Theory]
    [InlineData("Petar Petrović-Šćekić")]
    [InlineData("O'Brien, ml.")]
    [InlineData("Auto servis d.o.o. (Niš)")]
    [InlineData("Petar ml.")]
    [InlineData("dr. Petar J.J. Zmaj")]
    public async Task An_ordinary_name_is_accepted(string name)
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();
        var body = ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine);
        body["customerName"] = name;

        var response = await PostReservationAsync(client, body);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Theory]
    [InlineData("evil.com")]
    [InlineData("a.rs/x")]
    [InlineData("x@y")]
    [InlineData("http:x")]
    [InlineData("www.x")]
    [InlineData("NS.123.AB")]
    public async Task A_public_booking_with_a_link_in_the_plate_is_400(string plate)
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var client = fixture.Factory.CreateClient();
        var body = ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine);
        body["plateNumber"] = plate;

        var response = await PostReservationAsync(client, body);

        await WashScenario.AssertErrorAsync(response, HttpStatusCode.BadRequest, LinkInPlateError);
        Assert.Equal(0, await CountReservationsAsync(tenant));
        Assert.DoesNotContain(fixture.Email.Sent, e => e.TenantName == tenant.Name);
    }

    [Theory]
    [InlineData("BG 123-AA")]
    [InlineData("NS.123-AB")]
    [InlineData("ŠA 001-ČĆ")]
    public async Task An_ordinary_plate_is_accepted(string plate)
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();
        var body = ReservationBody(tenant.Slug, service.Id, bayA.Id, Nine);
        body["plateNumber"] = plate;

        var response = await PostReservationAsync(client, body);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    // The email greets the name that was sent, not the stored one: it is checked for a
    // known phone number too, and a stored name stands in nobody's way.
    [Fact]
    public async Task A_known_phone_number_changes_nothing_about_the_name_check()
    {
        var (tenant, bayA, bayB, service) = await ArrangeAsync();
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var client = factory.CreateClient();
        using var worker = fixture.Factory.CreateClient();
        await AuthenticateAsWorkerAsync(worker, tenant);
        var phoneBooking = WalkInBody(service.Id, bayA.Id, Nine);
        phoneBooking["customerName"] = "Pera / firma @ Niš";
        Assert.Equal(HttpStatusCode.Created, (await PostWalkInAsync(worker, phoneBooking)).StatusCode);
        var body = ReservationBody(tenant.Slug, service.Id, bayB.Id, Nine);
        body["customerPhone"] = phoneBooking["customerPhone"];

        body["customerName"] = phoneBooking["customerName"];
        var refused = await PostReservationAsync(client, body);
        body["customerName"] = "Pera Perić";
        var accepted = await PostReservationAsync(client, body);

        await WashScenario.AssertErrorAsync(refused, HttpStatusCode.BadRequest, LinkInNameError);
        Assert.Equal(HttpStatusCode.Created, accepted.StatusCode);
    }

    // ---- POST /reservations/walk-in (worker) --------------------------------------

    [Fact]
    public async Task Walk_in_without_token_returns_401()
    {
        var (_, bayA, _, service) = await ArrangeAsync();
        using var client = fixture.Factory.CreateClient();

        var response = await PostWalkInAsync(client, WalkInBody(service.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task Walk_in_as_worker_returns_201_confirmed()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsWorkerAsync(client, tenant);

        var response = await PostWalkInAsync(client, WalkInBody(service.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var body = await ReadCreateResponseAsync(response);
        Assert.Equal((int)ReservationStatus.Confirmed, body.Status);

        var reservation = await _data.GetReservationAsync(body.Id);
        Assert.NotNull(reservation);
        Assert.Equal(ReservationCreatedBy.Worker, reservation.CreatedBy);
        Assert.Equal(tenant.Id, reservation.TenantId);
    }

    [Fact]
    public async Task Walk_in_conflict_returns_409()
    {
        var (tenant, bayA, _, service) = await ArrangeAsync();
        await ExistingNineAsync(tenant, bayA, service);
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsWorkerAsync(client, tenant);

        var response = await PostWalkInAsync(client, WalkInBody(service.Id, bayA.Id, Nine));

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task Walk_in_with_other_tenants_bay_returns_404()
    {
        var (tenant, _, _, service) = await ArrangeAsync();
        var other = await _data.CreateTenantAsync();
        var otherBay = await _data.CreateBayAsync(other.Id, "A");
        using var client = fixture.Factory.CreateClient();
        await AuthenticateAsWorkerAsync(client, tenant);

        var response = await PostWalkInAsync(client, WalkInBody(service.Id, otherBay.Id, Nine));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    // ---- helpers ------------------------------------------------------------------

    private const string LinkInNameError =
        "Ime ne sme da sadrži „/“, „:“, „@“, „www.“ ni tačku iza koje odmah slede slova (kao u „sajt.com“). Posle tačke ostavite razmak.";

    private const string LinkInPlateError =
        "Tablica ne sme da sadrži „/“, „:“, „@“, „www.“ ni tačku iza koje odmah slede slova. Unesite samo registarsku oznaku.";

    private async Task<int> CountReservationsAsync(Tenant tenant)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<AppDbContext>().Reservations
            .IgnoreQueryFilters()
            .CountAsync(r => r.TenantId == tenant.Id, TestContext.Current.CancellationToken);
    }

    private async Task<(Tenant Tenant, Bay BayA, Bay BayB, Service Service)> ArrangeAsync()
    {
        var tenant = await _data.CreateTenantAsync();
        var bayA = await _data.CreateBayAsync(tenant.Id, "A");
        var bayB = await _data.CreateBayAsync(tenant.Id, "B");
        var service = await _data.CreateServiceAsync(tenant.Id, 30);
        return (tenant, bayA, bayB, service);
    }

    // The "existing" reservation every conflict test starts from: bay A, 09:00Z–09:30Z.
    private Task ExistingNineAsync(
        Tenant tenant, Bay bay, Service service, ReservationStatus status = ReservationStatus.Confirmed) =>
        _data.CreateReservationAsync(
            tenant.Id, bay.Id, service.Id,
            At(9, 0).UtcDateTime, At(9, 30).UtcDateTime, status);

    private async Task AuthenticateAsWorkerAsync(HttpClient client, Tenant tenant)
    {
        var email = await _data.CreateUserAsync(tenant.Id, "Worker");
        var token = await _data.LoginAsync(client, email);
        client.DefaultRequestHeaders.Authorization = new("Bearer", token);
    }

    private static DateTimeOffset At(int hour, int minute) =>
        new(Date.Year, Date.Month, Date.Day, hour, minute, 0, TimeSpan.Zero);

    private static string NewPhone() => "06" + Random.Shared.Next(10_000_000, 100_000_000);

    // Walk-in body has no tenantSlug: the tenant comes from the JWT.
    private static Dictionary<string, object?> WalkInBody(Guid serviceId, Guid bayId, string startsAt) => new()
    {
        ["serviceId"] = serviceId,
        ["bayId"] = bayId,
        ["startsAt"] = startsAt,
        ["customerName"] = "Test Customer",
        ["customerPhone"] = NewPhone(),
        ["customerEmail"] = "customer@tests.local",
    };

    // Public customer body: same as the walk-in body plus the tenant slug.
    private static Dictionary<string, object?> ReservationBody(string tenantSlug, Guid serviceId, Guid bayId, string startsAt)
    {
        var body = WalkInBody(serviceId, bayId, startsAt);
        body["tenantSlug"] = tenantSlug;
        return body;
    }

    private static Task<HttpResponseMessage> PostReservationAsync(HttpClient client, object body) =>
        client.PostAsJsonAsync("/reservations", body, TestContext.Current.CancellationToken);

    private static Task<HttpResponseMessage> PostWalkInAsync(HttpClient client, object body) =>
        client.PostAsJsonAsync("/reservations/walk-in", body, TestContext.Current.CancellationToken);

    private static async Task<CreateResponse> ReadCreateResponseAsync(HttpResponseMessage response)
    {
        var body = await response.Content.ReadFromJsonAsync<CreateResponse>(TestContext.Current.CancellationToken);
        return body!;
    }
}
