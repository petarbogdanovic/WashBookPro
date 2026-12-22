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

// Recording real washes (ADR-032): start, finish, the day list and tenant isolation.
[Collection(ApiCollection.Name)]
public sealed class WashTests(PostgresFixture fixture)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class ManualTimeProvider : TimeProvider
    {
        public DateTimeOffset Now { get; set; }

        public override DateTimeOffset GetUtcNow() => Now;
    }

    private Task<WashScenario> ArrangeAsync(string role = "Worker") => CreateAsync(fixture, role: role);

    // ---- happy paths ----------------------------------------------------------------

    [Theory]
    [InlineData("Worker", 0)]
    [InlineData("Owner", 1)]
    public async Task Walk_in_is_started_and_completed(string role, int paymentMethod)
    {
        using var s = await ArrangeAsync(role);
        var id = Guid.NewGuid();

        var started = await s.StartAsync(s.StartBody(id));

        Assert.Equal(HttpStatusCode.Created, started.StatusCode);
        var body = await JsonAsync(started);
        Assert.Equal(
            ["id", "reservationId", "plateNumber", "status", "startedAt", "completedAt", "listPriceRsd",
                "priceRsd", "priceReason", "paymentMethod", "voidedAt", "voidReason", "bay", "service",
                "startedBy", "completedBy"],
            body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(id, body.GetProperty("id").GetGuid());
        Assert.Equal(0, body.GetProperty("status").GetInt32());
        Assert.Equal(1000, body.GetProperty("listPriceRsd").GetDecimal());
        Assert.Equal(JsonValueKind.Null, body.GetProperty("reservationId").ValueKind);
        Assert.Equal(JsonValueKind.Null, body.GetProperty("completedBy").ValueKind);
        Assert.Equal(JsonValueKind.Null, body.GetProperty("paymentMethod").ValueKind);
        Assert.Equal(s.Bay.Id, body.GetProperty("bay").GetProperty("id").GetGuid());
        Assert.Equal(s.Service.Name, body.GetProperty("service").GetProperty("name").GetString());
        Assert.Equal("Marko", body.GetProperty("startedBy").GetProperty("name").GetString());
        Assert.EndsWith("Z", body.GetProperty("startedAt").GetString());
        Assert.InRange(
            DateTime.UtcNow - body.GetProperty("startedAt").GetDateTime(), TimeSpan.Zero, TimeSpan.FromMinutes(1));

        var completed = await s.CompleteAsync(id, paymentMethod);

        Assert.Equal(HttpStatusCode.OK, completed.StatusCode);
        var done = await JsonAsync(completed);
        Assert.Equal(1, done.GetProperty("status").GetInt32());
        Assert.Equal(paymentMethod, done.GetProperty("paymentMethod").GetInt32());
        Assert.Equal(1000, done.GetProperty("priceRsd").GetDecimal());
        Assert.Equal(s.WorkerId, done.GetProperty("completedBy").GetProperty("id").GetGuid());
        Assert.True(done.GetProperty("completedAt").GetDateTime() >= done.GetProperty("startedAt").GetDateTime());
    }

    [Theory]
    [InlineData(ReservationStatus.Pending)]
    [InlineData(ReservationStatus.Confirmed)]
    public async Task Wash_from_a_reservation_moves_it_to_in_progress_and_completed(ReservationStatus initial)
    {
        using var s = await ArrangeAsync();
        var reservation = await s.ReserveAsync(initial);
        // Bay and service may differ from what was booked.
        var otherBay = await s.Data.CreateBayAsync(s.Tenant.Id, "Boks 2");
        var otherService = await s.Data.CreateServiceAsync(s.Tenant.Id, 60);
        var body = s.StartBody(reservationId: reservation.Id);
        body["bayId"] = otherBay.Id;
        body["serviceId"] = otherService.Id;

        var started = await s.StartAsync(body);

        Assert.Equal(HttpStatusCode.Created, started.StatusCode);
        var wash = await JsonAsync(started);
        Assert.Equal(reservation.Id, wash.GetProperty("reservationId").GetGuid());
        Assert.Equal(otherBay.Id, wash.GetProperty("bay").GetProperty("id").GetGuid());
        Assert.Equal(ReservationStatus.InProgress, await s.StatusOfAsync(reservation));

        var completed = await s.CompleteAsync((Guid)body["id"]!);

        Assert.Equal(HttpStatusCode.OK, completed.StatusCode);
        Assert.Equal(ReservationStatus.Completed, await s.StatusOfAsync(reservation));
    }

    [Theory]
    [InlineData(ReservationStatus.InProgress)]
    [InlineData(ReservationStatus.Completed)]
    [InlineData(ReservationStatus.Cancelled)]
    [InlineData(ReservationStatus.NoShow)]
    public async Task Reservation_in_another_status_returns_409(ReservationStatus status)
    {
        using var s = await ArrangeAsync();
        var reservation = await s.ReserveAsync(status);

        var response = await s.StartAsync(s.StartBody(reservationId: reservation.Id));

        await AssertErrorAsync(response, HttpStatusCode.Conflict, "Iz ove rezervacije pranje ne može da se započne.");
        Assert.Equal(status, await s.StatusOfAsync(reservation));
        Assert.Empty(await s.WashesAsync());
    }

    [Fact]
    public async Task Start_is_allowed_while_the_bay_is_reserved_and_another_wash_runs_in_it()
    {
        using var s = await ArrangeAsync();
        var now = DateTime.UtcNow;
        await s.Data.CreateReservationAsync(
            s.Tenant.Id, s.Bay.Id, s.Service.Id, now.AddMinutes(-10), now.AddMinutes(20));

        await s.StartedAsync();
        await s.StartedAsync();

        Assert.Equal(2, (await s.WashesAsync()).Count);
    }

    // ---- the worker -----------------------------------------------------------------

    [Fact]
    public async Task Worker_comes_from_the_token_and_the_finisher_may_differ()
    {
        using var s = await ArrangeAsync();
        var other = await s.CreateWorkerAsync("Ana");
        var body = s.StartBody();
        body["workerId"] = other;
        body["startedByWorkerId"] = other;

        Assert.Equal(HttpStatusCode.Created, (await s.StartAsync(body)).StatusCode);
        await s.EnterPinAsync(other);
        var response = await s.Client.PostAsJsonAsync(
            $"/washes/{body["id"]}/complete",
            new { paymentMethod = 0, priceRsd = 1000, workerId = s.WorkerId, completedByWorkerId = s.WorkerId },
            Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var stored = Assert.Single(await s.WashesAsync());
        Assert.Equal(s.WorkerId, stored.StartedByWorkerId);
        Assert.Equal(other, stored.CompletedByWorkerId);
    }

    [Theory]
    [InlineData("Worker")]
    [InlineData("Owner")]
    public async Task Writes_without_a_pin_return_403_and_the_list_still_works(string role)
    {
        using var s = await ArrangeAsync(role);
        var id = await s.StartedAsync();
        s.UseStaffToken();

        var start = await s.StartAsync(s.StartBody());
        var complete = await s.CompleteAsync(id);

        await AssertErrorAsync(start, HttpStatusCode.Forbidden, "Potreban je PIN radnika.");
        await AssertErrorAsync(complete, HttpStatusCode.Forbidden, "Potreban je PIN radnika.");
        Assert.Null(Assert.Single(await s.WashesAsync()).CompletedAt);
        Assert.Single(await s.ListAsync(BelgradeToday()));
    }

    [Fact]
    public async Task Deactivated_worker_gets_403_on_writes()
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();
        await s.ExecuteAsync(db =>
        {
            var worker = db.Workers.IgnoreQueryFilters().Single(w => w.Id == s.WorkerId);
            worker.IsActive = false;
        });

        var start = await s.StartAsync(s.StartBody());
        var complete = await s.CompleteAsync(id);

        await AssertErrorAsync(start, HttpStatusCode.Forbidden, "Radnik više nije aktivan.");
        await AssertErrorAsync(complete, HttpStatusCode.Forbidden, "Radnik više nije aktivan.");
        Assert.Null(Assert.Single(await s.WashesAsync()).CompletedAt);
    }

    [Fact]
    public async Task Anonymous_requests_get_401()
    {
        using var client = fixture.Factory.CreateClient();

        var responses = new[]
        {
            await client.GetAsync("/washes?date=2030-01-15", Ct),
            await client.PostAsJsonAsync("/washes", new { }, Ct),
            await client.PostAsJsonAsync($"/washes/{Guid.NewGuid()}/complete", new { }, Ct),
        };

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode));
    }

    // ---- validation -----------------------------------------------------------------

    [Theory]
    [InlineData(" ns 123-ab ", "NS123AB")]
    [InlineData("šđ-čćž 1", "ŠĐČĆŽ1")]
    [InlineData("bg – 001", "BG001")]
    [InlineData("ab", "AB")]
    [InlineData("ABCD EFGH-1234 5678", "ABCDEFGH12345678")]
    [InlineData("mü-ab 123", "MÜAB123")]
    // Decomposed (letter + combining caron) equals the composed letter.
    [InlineData("s\u030C 123", "\u0160123")]
    public async Task Plate_is_normalized(string input, string expected)
    {
        using var s = await ArrangeAsync();

        var response = await s.StartAsync(s.StartBody(plate: input));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal(expected, (await JsonAsync(response)).GetProperty("plateNumber").GetString());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData(" - ")]
    [InlineData("A")]
    [InlineData("ABCDEFGH123456789")]
    [InlineData("NS!23")]
    [InlineData("NS.123")]
    [InlineData("NS×123")]
    [InlineData("NS١٢٣")]
    public async Task Invalid_plate_returns_400(string? plate)
    {
        using var s = await ArrangeAsync();

        var response = await s.StartAsync(s.StartBody(plate: plate));

        await AssertErrorAsync(
            response, HttpStatusCode.BadRequest, "Unesite ispravnu tablicu (od 2 do 16 slova i cifara).");
        Assert.Empty(await s.WashesAsync());
    }

    [Theory]
    [InlineData("НС123АБ")]
    [InlineData("NS123АB")]
    [InlineData("ΑΒ123")]
    [InlineData("ＮＳ123")]
    public async Task Plate_in_another_script_returns_400(string plate)
    {
        using var s = await ArrangeAsync();

        var response = await s.StartAsync(s.StartBody(plate: plate));

        await AssertErrorAsync(response, HttpStatusCode.BadRequest, "Unesite tablicu latinicom.");
        Assert.Empty(await s.WashesAsync());
    }

    [Fact]
    public async Task Composed_and_decomposed_plate_are_the_same_content()
    {
        using var s = await ArrangeAsync();
        var id = Guid.NewGuid();

        var composed = await s.StartAsync(s.StartBody(id, plate: "\u0160A123"));
        var decomposed = await s.StartAsync(s.StartBody(id, plate: "S\u030CA123"));

        Assert.Equal(HttpStatusCode.Created, composed.StatusCode);
        Assert.Equal(HttpStatusCode.OK, decomposed.StatusCode);
    }

    [Fact]
    public async Task Missing_id_returns_400()
    {
        using var s = await ArrangeAsync();

        var response = await s.StartAsync(s.StartBody(Guid.Empty));

        await AssertErrorAsync(response, HttpStatusCode.BadRequest, "ID pranja je obavezan.");
    }

    [Fact]
    public async Task Unknown_or_inactive_bay_and_service_return_404()
    {
        using var s = await ArrangeAsync();
        var inactiveBay = await s.Data.CreateBayAsync(s.Tenant.Id, "Ugašen", isActive: false);
        var inactiveService = await s.Data.CreateServiceAsync(s.Tenant.Id, 30, isActive: false);

        foreach (var (field, id, error) in new[]
        {
            ("bayId", inactiveBay.Id, "Boks nije pronađen."),
            ("bayId", Guid.NewGuid(), "Boks nije pronađen."),
            ("serviceId", inactiveService.Id, "Usluga nije pronađena."),
            ("serviceId", Guid.NewGuid(), "Usluga nije pronađena."),
        })
        {
            var body = s.StartBody();
            body[field] = id;
            await AssertErrorAsync(await s.StartAsync(body), HttpStatusCode.NotFound, error);
        }

        var unknownReservation = await s.StartAsync(s.StartBody(reservationId: Guid.NewGuid()));
        await AssertErrorAsync(unknownReservation, HttpStatusCode.NotFound, "Rezervacija nije pronađena.");
        Assert.Empty(await s.WashesAsync());
    }

    [Fact]
    public async Task List_price_is_a_snapshot()
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();
        await s.ExecuteAsync(db =>
        {
            var service = db.Services.IgnoreQueryFilters().Single(x => x.Id == s.Service.Id);
            service.PriceRsd = 2500;
        });

        // 1000 is below the new price but equal to the recorded one: no reason needed.
        var response = await s.CompleteAsync(id);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(1000, (await JsonAsync(response)).GetProperty("listPriceRsd").GetDecimal());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public async Task Lower_price_without_a_reason_returns_400(string? reason)
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();

        var response = await s.CompleteAsync(id, priceRsd: 999.99m, priceReason: reason);

        await AssertErrorAsync(response, HttpStatusCode.BadRequest, "Unesite razlog niže cene.");
        Assert.Null(Assert.Single(await s.WashesAsync()).CompletedAt);
    }

    [Theory]
    [InlineData(0, "  Stalna mušterija ", "Stalna mušterija")]
    [InlineData(800, "Popust", "Popust")]
    [InlineData(1000, "Ne treba", null)]
    [InlineData(1500, "Ne treba", null)]
    [InlineData(1000000, null, null)]
    public async Task Reason_is_stored_only_for_a_lower_price(int price, string? reason, string? stored)
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();

        var response = await s.CompleteAsync(id, priceRsd: price, priceReason: reason);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var wash = Assert.Single(await s.WashesAsync());
        Assert.Equal(price, wash.PriceRsd);
        Assert.Equal(stored, wash.PriceReason);
    }

    [Theory]
    [InlineData(null, 1000.0, "Izaberite način plaćanja.")]
    [InlineData(2, 1000.0, "Izaberite način plaćanja.")]
    [InlineData(-1, 1000.0, "Izaberite način plaćanja.")]
    [InlineData(0, null, "Unesite ispravnu cenu (od 0 do 1.000.000, najviše dve decimale).")]
    [InlineData(0, -1.0, "Unesite ispravnu cenu (od 0 do 1.000.000, najviše dve decimale).")]
    [InlineData(0, 1000000.01, "Unesite ispravnu cenu (od 0 do 1.000.000, najviše dve decimale).")]
    [InlineData(0, 1000.001, "Unesite ispravnu cenu (od 0 do 1.000.000, najviše dve decimale).")]
    public async Task Invalid_payment_or_price_returns_400(int? paymentMethod, double? price, string error)
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();

        var response = await s.CompleteAsync(id, paymentMethod, (decimal?)price);

        await AssertErrorAsync(response, HttpStatusCode.BadRequest, error);
        Assert.Null(Assert.Single(await s.WashesAsync()).CompletedAt);
    }

    [Fact]
    public async Task Too_long_reason_returns_400()
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();

        var response = await s.CompleteAsync(id, priceRsd: 1, priceReason: new string('a', 201));

        await AssertErrorAsync(response, HttpStatusCode.BadRequest, "Razlog može imati najviše 200 znakova.");
    }

    [Fact]
    public async Task Completing_an_unknown_wash_returns_404_and_a_voided_one_409()
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();
        await VoidAsync(s, id);

        await AssertErrorAsync(
            await s.CompleteAsync(Guid.NewGuid()), HttpStatusCode.NotFound, "Pranje nije pronađeno.");
        await AssertErrorAsync(await s.CompleteAsync(id), HttpStatusCode.Conflict, "Pranje je stornirano.");
        var listed = Assert.Single(await s.ListAsync(BelgradeToday()));
        Assert.Equal(2, listed.GetProperty("status").GetInt32());
    }

    // ---- repeated requests ----------------------------------------------------------

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Repeated_start_returns_the_same_wash_and_writes_nothing(bool fromReservation)
    {
        using var s = await ArrangeAsync();
        var reservation = fromReservation ? await s.ReserveAsync() : null;
        var body = s.StartBody(reservationId: reservation?.Id);
        var first = await s.StartAsync(body);
        var audited = (await s.AuditAsync()).Count;

        // The same plate typed differently is the same content.
        body["plateNumber"] = "ns-123 ab";
        var second = await s.StartAsync(body);

        Assert.Equal(HttpStatusCode.Created, first.StatusCode);
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        Assert.Equal(await first.Content.ReadAsStringAsync(Ct), await second.Content.ReadAsStringAsync(Ct));
        Assert.Single(await s.WashesAsync());
        Assert.Equal(audited, (await s.AuditAsync()).Count);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Parallel_identical_starts_make_one_wash(bool fromReservation)
    {
        using var s = await ArrangeAsync();
        var reservation = fromReservation ? await s.ReserveAsync() : null;
        var body = s.StartBody(reservationId: reservation?.Id);

        var responses = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => s.StartAsync(body)));

        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.Created);
        Assert.Equal(4, responses.Count(r => r.StatusCode == HttpStatusCode.OK));
        Assert.Single(await s.WashesAsync());
        var audit = await s.AuditAsync();
        Assert.Single(audit, a => a.Action == "wash.started");
        Assert.Equal(fromReservation ? 2 : 1, audit.Count);
    }

    [Fact]
    public async Task Same_id_with_different_content_returns_409()
    {
        using var s = await ArrangeAsync();
        var reservation = await s.ReserveAsync();
        var otherBay = await s.Data.CreateBayAsync(s.Tenant.Id, "Boks 2");
        var otherService = await s.Data.CreateServiceAsync(s.Tenant.Id, 60);
        var id = await s.StartedAsync();

        foreach (var (field, value) in new (string, object)[]
        {
            ("plateNumber", "BG999ZZ"),
            ("bayId", otherBay.Id),
            ("serviceId", otherService.Id),
            ("reservationId", reservation.Id),
        })
        {
            var body = s.StartBody(id);
            body[field] = value;
            await AssertErrorAsync(
                await s.StartAsync(body), HttpStatusCode.Conflict, "Pranje sa ovim ID-jem već postoji.");
        }

        Assert.Equal("NS123AB", Assert.Single(await s.WashesAsync()).PlateNumber);
        Assert.Equal(ReservationStatus.Confirmed, await s.StatusOfAsync(reservation));
        Assert.Single(await s.AuditAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task One_reservation_gets_one_wash(bool parallel)
    {
        using var s = await ArrangeAsync();
        var reservation = await s.ReserveAsync();

        Task<HttpResponseMessage> Start() => s.StartAsync(s.StartBody(reservationId: reservation.Id));
        var responses = parallel
            ? await Task.WhenAll(Start(), Start())
            : [await Start(), await Start()];

        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.Created);
        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.Conflict);
        Assert.Single(await s.WashesAsync());
        Assert.Equal(ReservationStatus.InProgress, await s.StatusOfAsync(reservation));
        Assert.Equal(2, (await s.AuditAsync()).Count);
    }

    // PATCH status can still put the reservation back until Gate 5: the unique index holds.
    [Fact]
    public async Task Reservation_reset_to_confirmed_still_cannot_get_a_second_wash()
    {
        using var s = await ArrangeAsync();
        var reservation = await s.ReserveAsync();
        await s.StartedAsync(reservation.Id);
        var patch = await s.Client.PatchAsJsonAsync(
            $"/reservations/{reservation.Id}/status", new { status = (int)ReservationStatus.Confirmed }, Ct);
        Assert.Equal(HttpStatusCode.NoContent, patch.StatusCode);

        var response = await s.StartAsync(s.StartBody(reservationId: reservation.Id));

        await AssertErrorAsync(response, HttpStatusCode.Conflict, "Za ovu rezervaciju već postoji pranje.");
        Assert.Single(await s.WashesAsync());
        Assert.Equal(ReservationStatus.Confirmed, await s.StatusOfAsync(reservation));
        Assert.Equal(2, (await s.AuditAsync()).Count);
    }

    [Fact]
    public async Task Repeated_completion_returns_200_and_different_values_409()
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();
        var first = await s.CompleteAsync(id, 0, 800, "Popust");

        var same = await s.CompleteAsync(id, 0, 800.00m, " Popust ");

        Assert.Equal(HttpStatusCode.OK, same.StatusCode);
        Assert.Equal(await first.Content.ReadAsStringAsync(Ct), await same.Content.ReadAsStringAsync(Ct));
        foreach (var (method, price, reason) in new[] { (1, 800m, "Popust"), (0, 700m, "Popust"), (0, 800m, "Drugo") })
        {
            await AssertErrorAsync(
                await s.CompleteAsync(id, method, price, reason),
                HttpStatusCode.Conflict,
                "Pranje je već naplaćeno sa drugim podacima.");
        }

        Assert.Equal(800, Assert.Single(await s.WashesAsync()).PriceRsd);
        Assert.Single(await s.AuditAsync(), a => a.Action == "wash.completed");
    }

    [Fact]
    public async Task Parallel_completions_record_one_change()
    {
        using var s = await ArrangeAsync();
        var reservation = await s.ReserveAsync();
        var id = await s.StartedAsync(reservation.Id);

        var responses = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => s.CompleteAsync(id)));

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        var audit = await s.AuditAsync();
        Assert.Single(audit, a => a.Action == "wash.completed");
        Assert.Equal(4, audit.Count);
    }

    // ---- tenant isolation -----------------------------------------------------------

    [Fact]
    public async Task Ids_of_another_tenant_return_404_and_change_nothing()
    {
        using var a = await ArrangeAsync();
        using var b = await ArrangeAsync();
        var reservation = await b.ReserveAsync();

        foreach (var (field, value, error) in new (string, Guid, string)[]
        {
            ("bayId", b.Bay.Id, "Boks nije pronađen."),
            ("serviceId", b.Service.Id, "Usluga nije pronađena."),
            ("reservationId", reservation.Id, "Rezervacija nije pronađena."),
        })
        {
            var body = a.StartBody();
            body[field] = value;
            await AssertErrorAsync(await a.StartAsync(body), HttpStatusCode.NotFound, error);
        }

        Assert.Empty(await a.WashesAsync());
        Assert.Empty(await a.AuditAsync());
        Assert.Empty(await b.WashesAsync());
        Assert.Empty(await b.AuditAsync());
        Assert.Equal(ReservationStatus.Confirmed, await b.StatusOfAsync(reservation));
    }

    [Fact]
    public async Task Another_tenants_wash_cannot_be_listed_completed_or_taken_over()
    {
        using var a = await ArrangeAsync();
        using var b = await ArrangeAsync();
        var foreign = await b.StartedAsync();

        var complete = await a.CompleteAsync(foreign);
        var start = await a.StartAsync(a.StartBody(foreign));

        await AssertErrorAsync(complete, HttpStatusCode.NotFound, "Pranje nije pronađeno.");
        Assert.Equal(HttpStatusCode.Conflict, start.StatusCode);
        // Nothing but the generic message: no trace of the other tenant's wash.
        var body = await JsonAsync(start);
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal("Pranje sa ovim ID-jem već postoji.", body.GetProperty("error").GetString());
        Assert.Empty(await a.ListAsync(BelgradeToday()));
        Assert.Empty(await a.WashesAsync());
        Assert.Empty(await a.AuditAsync());
        var stored = Assert.Single(await b.WashesAsync());
        Assert.Null(stored.CompletedAt);
        Assert.Single(await b.AuditAsync());
    }

    [Fact]
    public async Task Terminal_token_of_another_tenants_worker_is_not_issued()
    {
        using var a = await ArrangeAsync();
        using var b = await ArrangeAsync();
        a.UseStaffToken();

        var response = await a.Client.PostAsJsonAsync(
            "/terminal/session", new { workerId = b.WorkerId, pin = Pin }, Ct);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    // ---- GET /washes ----------------------------------------------------------------

    [Theory]
    [InlineData("")]
    [InlineData("15.01.2030")]
    [InlineData("2030-13-01")]
    [InlineData("9999-12-31")]
    public async Task Invalid_date_returns_400(string date)
    {
        using var s = await ArrangeAsync();

        var response = await s.Client.GetAsync($"/washes?date={date}", Ct);

        await AssertErrorAsync(response, HttpStatusCode.BadRequest, "Unesite datum u formatu GGGG-MM-DD.");
    }

    // Belgrade is UTC+1 in March before the DST change, so midnight is 23:00Z.
    [Fact]
    public async Task Days_are_belgrade_days_and_an_unfinished_wash_stays_visible_today()
    {
        var clock = new ManualTimeProvider { Now = At(9, 22, 58) };
        using var factory = fixture.Factory.WithWebHostBuilder(b =>
            b.ConfigureTestServices(x => x.AddSingleton<TimeProvider>(clock)));
        using var s = await CreateAsync(fixture, factory);

        var finishedYesterday = await s.StartedAsync();
        await s.CompleteAsync(finishedYesterday);
        clock.Now = At(9, 22, 59);
        var lateUnfinished = await s.StartedAsync();
        var finishedAfterMidnight = await s.StartedAsync();
        clock.Now = At(9, 23, 0);
        var afterMidnight = await s.StartedAsync();
        await s.CompleteAsync(finishedAfterMidnight);

        Assert.Equal(
            new[] { finishedYesterday, lateUnfinished, finishedAfterMidnight }.Order(),
            Ids(await s.ListAsync("2030-03-09")).Order());
        var today = Ids(await s.ListAsync("2030-03-10"));
        Assert.Equal(
            new[] { lateUnfinished, finishedAfterMidnight, afterMidnight }.Order(), today.Order());
        // Ordered by start.
        Assert.Equal(afterMidnight, today[^1]);

        // Two days later only the unfinished ones are carried over, and only into today.
        clock.Now = At(11, 12, 0);
        Assert.Equal(
            new[] { lateUnfinished, afterMidnight }.Order(), Ids(await s.ListAsync("2030-03-11")).Order());
        Assert.Empty(await s.ListAsync("2030-03-12"));
    }

    // ---- helpers --------------------------------------------------------------------

    private static DateTimeOffset At(int day, int hour, int minute) =>
        new(2030, 3, day, hour, minute, 0, TimeSpan.Zero);

    private static List<Guid> Ids(List<JsonElement> washes) =>
        washes.Select(w => w.GetProperty("id").GetGuid()).ToList();

    private static string BelgradeToday() =>
        TimeZoneInfo.ConvertTimeBySystemTimeZoneId(DateTime.UtcNow, "Europe/Belgrade").ToString("yyyy-MM-dd");

    // No void endpoint until Gate 5.
    private static Task VoidAsync(WashScenario s, Guid id) => s.ExecuteAsync(db =>
    {
        var wash = db.Washes.IgnoreQueryFilters().Single(w => w.Id == id);
        wash.VoidedAt = DateTime.UtcNow;
        wash.VoidReason = "Greška";
    });
}
