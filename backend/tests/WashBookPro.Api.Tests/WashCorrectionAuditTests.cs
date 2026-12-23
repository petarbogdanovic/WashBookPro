using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;
using static WashBookPro.Api.Tests.Infrastructure.WashScenario;

namespace WashBookPro.Api.Tests;

// Voiding and correcting a wash (ADR-032): who may, what changes, and exactly one
// audit row per change.
[Collection(ApiCollection.Name)]
public sealed class WashCorrectionAuditTests(PostgresFixture fixture)
{
    private const string PastDayError = "Prošle dane može da menja samo vlasnik.";
    private const string OwnerOnlyError = "Pranje može da stornira samo vlasnik.";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class ManualTimeProvider : TimeProvider
    {
        public DateTimeOffset Now { get; set; }

        public override DateTimeOffset GetUtcNow() => Now;
    }

    // ---- void -----------------------------------------------------------------------

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Void_keeps_the_wash_and_frees_its_reservation(bool completed)
    {
        using var s = await CreateAsync(fixture, role: "Owner");
        var reservation = await s.ReserveTodayAsync();
        var id = await s.StartedAsync(reservation.Id);
        if (completed) await s.CompleteAsync(id, 1, 900, "Popust");
        var before = (await s.AuditAsync()).Count;

        var response = await VoidAsync(s, id, "  Pogrešna tablica ");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await JsonAsync(response);
        Assert.Equal((int)WashStatus.Voided, body.GetProperty("status").GetInt32());
        Assert.Equal("Pogrešna tablica", body.GetProperty("voidReason").GetString());
        var wash = Assert.Single(await s.WashesAsync());
        Assert.NotNull(wash.VoidedAt);
        Assert.Null(wash.VoidedByWorkerId);
        Assert.Equal(s.UserId, wash.VoidedByUserId);
        Assert.Equal(completed ? 900m : null, wash.PriceRsd);
        Assert.Equal(completed ? PaymentMethod.Card : null, wash.PaymentMethod);
        Assert.Equal(ReservationStatus.Confirmed, await s.StatusOfAsync(reservation));

        var rows = (await s.AuditAsync()).Skip(before).ToList();
        Assert.Equal(2, rows.Count);
        var voided = Assert.Single(rows, r => r.Action == "wash.voided");
        AssertActor(voided, s, byOwner: true);
        Assert.Equal(id, voided.EntityId);
        Assert.Equal("Pogrešna tablica", voided.Reason);
        Assert.Equal(
            (int)(completed ? WashStatus.Completed : WashStatus.InProgress),
            Json(voided.OldValue).GetProperty("status").GetInt32());
        Assert.Equal((int)WashStatus.Voided, Json(voided.NewValue).GetProperty("status").GetInt32());
        var freed = Assert.Single(rows, r => r.Action == "reservation.status");
        AssertActor(freed, s, byOwner: true);
        AssertStatusChange(
            freed,
            completed ? ReservationStatus.Completed : ReservationStatus.InProgress,
            ReservationStatus.Confirmed);

        // A new wash can be started from the same reservation.
        await s.StartedAsync(reservation.Id);
        Assert.Equal(ReservationStatus.InProgress, await s.StatusOfAsync(reservation));
    }

    // A terminal token has role Worker, also on a tablet signed in by the owner.
    [Theory]
    [InlineData("Worker", false)]
    [InlineData("Worker", true)]
    [InlineData("Owner", false)]
    [InlineData("Owner", true)]
    public async Task A_worker_cannot_void_a_wash(string role, bool completed)
    {
        using var s = await CreateAsync(fixture, role: role);
        var reservation = await s.ReserveTodayAsync();
        var id = await s.StartedAsync(reservation.Id);
        if (completed) await s.CompleteAsync(id);
        var audited = (await s.AuditAsync()).Count;
        var body = new { reason = "Greška" };

        await AssertErrorAsync(
            await s.Client.PostAsJsonAsync($"/washes/{id}/void", body, Ct), HttpStatusCode.Forbidden, OwnerOnlyError);
        if (role == "Worker")
        {
            // The account itself, without a PIN.
            await AssertErrorAsync(await VoidAsync(s, id), HttpStatusCode.Forbidden, OwnerOnlyError);
        }

        var wash = Assert.Single(await s.WashesAsync());
        Assert.Null(wash.VoidedAt);
        Assert.Null(wash.VoidReason);
        Assert.Equal(
            completed ? ReservationStatus.Completed : ReservationStatus.InProgress,
            await s.StatusOfAsync(reservation));
        Assert.Equal(audited, (await s.AuditAsync()).Count);
    }

    [Theory]
    [InlineData(null, "Unesite razlog storna.")]
    [InlineData("   ", "Unesite razlog storna.")]
    [InlineData("201", "Razlog može imati najviše 200 znakova.")]
    public async Task Void_without_a_usable_reason_changes_nothing(string? reason, string error)
    {
        using var s = await CreateAsync(fixture, role: "Owner");
        var id = await s.StartedAsync();
        if (reason == "201") reason = new string('a', 201);

        await AssertErrorAsync(await VoidAsync(s, id, reason), HttpStatusCode.BadRequest, error);

        Assert.Null(Assert.Single(await s.WashesAsync()).VoidedAt);
        Assert.Single(await s.AuditAsync());
    }

    [Fact]
    public async Task Repeated_void_writes_nothing_and_another_reason_is_409()
    {
        using var s = await CreateAsync(fixture, role: "Owner");
        var id = await s.StartedAsync();
        var first = await VoidAsync(s, id, "Greška");

        var same = await VoidAsync(s, id, " Greška ");
        var other = await VoidAsync(s, id, "Drugo");

        Assert.Equal(HttpStatusCode.OK, same.StatusCode);
        Assert.Equal(await first.Content.ReadAsStringAsync(Ct), await same.Content.ReadAsStringAsync(Ct));
        await AssertErrorAsync(other, HttpStatusCode.Conflict, "Pranje je već stornirano sa drugim razlogom.");
        Assert.Single(await s.AuditAsync(), r => r.Action == "wash.voided");
        Assert.Equal("Greška", Assert.Single(await s.WashesAsync()).VoidReason);
    }

    // ---- correction -----------------------------------------------------------------

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Correction_changes_the_charge_and_audits_only_what_changed(bool byOwner)
    {
        using var s = await CreateAsync(fixture, role: byOwner ? "Owner" : "Worker");
        var id = await s.StartedAsync();
        await s.CompleteAsync(id);
        var completed = Assert.Single(await s.WashesAsync());
        if (byOwner) s.UseStaffToken();

        var lower = await CorrectAsync(s, id, 0, 800, " Ogrebotina ");

        Assert.Equal(HttpStatusCode.OK, lower.StatusCode);
        var body = await JsonAsync(lower);
        Assert.Equal(800, body.GetProperty("priceRsd").GetDecimal());
        Assert.Equal("Ogrebotina", body.GetProperty("priceReason").GetString());
        var row = (await s.AuditAsync())[^1];
        Assert.Equal("wash.corrected", row.Action);
        AssertActor(row, s, byOwner);
        Assert.Equal("Ogrebotina", row.Reason);
        Assert.Equal(["priceReason", "priceRsd"], Names(row.OldValue));
        Assert.Equal(1000, Json(row.OldValue).GetProperty("priceRsd").GetDecimal());
        Assert.Equal(JsonValueKind.Null, Json(row.OldValue).GetProperty("priceReason").ValueKind);
        Assert.Equal(800, Json(row.NewValue).GetProperty("priceRsd").GetDecimal());
        Assert.Equal("Ogrebotina", Json(row.NewValue).GetProperty("priceReason").GetString());

        // At or above the list price there is no price reason; the audit keeps why.
        var higher = await CorrectAsync(s, id, 1, 1200, "Ipak kartica");

        Assert.Equal(HttpStatusCode.OK, higher.StatusCode);
        var wash = Assert.Single(await s.WashesAsync());
        Assert.Equal(1200, wash.PriceRsd);
        Assert.Equal(PaymentMethod.Card, wash.PaymentMethod);
        Assert.Null(wash.PriceReason);
        Assert.Equal(completed.CompletedAt, wash.CompletedAt);
        Assert.Equal(completed.CompletedByWorkerId, wash.CompletedByWorkerId);
        var last = (await s.AuditAsync())[^1];
        Assert.Equal("Ipak kartica", last.Reason);
        Assert.Equal(["paymentMethod", "priceReason", "priceRsd"], Names(last.NewValue));
        Assert.Equal(0, Json(last.OldValue).GetProperty("paymentMethod").GetInt32());
        Assert.Equal(1, Json(last.NewValue).GetProperty("paymentMethod").GetInt32());
        Assert.Equal(4, (await s.AuditAsync()).Count);

        // The same values again: nothing to write, whatever the reason says.
        var same = await CorrectAsync(s, id, 1, 1200.00m, "Drugi razlog");

        Assert.Equal(HttpStatusCode.OK, same.StatusCode);
        Assert.Equal(4, (await s.AuditAsync()).Count);
    }

    [Fact]
    public async Task Changing_only_the_payment_method_keeps_the_price_reason()
    {
        using var s = await CreateAsync(fixture);
        var id = await s.StartedAsync();
        await s.CompleteAsync(id, 0, 800, "Stalni gost");

        var response = await CorrectAsync(s, id, 1, 800, "Platio karticom");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("Stalni gost", (await JsonAsync(response)).GetProperty("priceReason").GetString());
        var wash = Assert.Single(await s.WashesAsync());
        Assert.Equal(PaymentMethod.Card, wash.PaymentMethod);
        Assert.Equal("Stalni gost", wash.PriceReason);
        var row = (await s.AuditAsync())[^1];
        Assert.Equal("wash.corrected", row.Action);
        Assert.Equal("Platio karticom", row.Reason);
        Assert.Equal(["paymentMethod"], Names(row.OldValue));
        Assert.Equal(["paymentMethod"], Names(row.NewValue));

        // Same price and payment method is a repeat, whatever the reason says.
        var repeat = await CorrectAsync(s, id, 1, 800, "Drugi razlog");

        Assert.Equal(HttpStatusCode.OK, repeat.StatusCode);
        Assert.Equal("Stalni gost", Assert.Single(await s.WashesAsync()).PriceReason);
        Assert.Equal(3, (await s.AuditAsync()).Count);
    }

    [Theory]
    [InlineData(null, 900, "x", "Izaberite način plaćanja.")]
    [InlineData(7, 900, "x", "Izaberite način plaćanja.")]
    [InlineData(0, null, "x", "Unesite ispravnu cenu (od 0 do 1.000.000, najviše dve decimale).")]
    [InlineData(0, -1, "x", "Unesite ispravnu cenu (od 0 do 1.000.000, najviše dve decimale).")]
    [InlineData(0, 900, null, "Unesite razlog izmene.")]
    [InlineData(0, 1200, " ", "Unesite razlog izmene.")]
    public async Task Invalid_correction_changes_nothing(int? method, int? price, string? reason, string error)
    {
        using var s = await CreateAsync(fixture);
        var id = await s.StartedAsync();
        await s.CompleteAsync(id);

        await AssertErrorAsync(await CorrectAsync(s, id, method, price, reason), HttpStatusCode.BadRequest, error);

        Assert.Equal(1000, Assert.Single(await s.WashesAsync()).PriceRsd);
        Assert.Equal(2, (await s.AuditAsync()).Count);
    }

    [Fact]
    public async Task Only_a_completed_wash_can_be_corrected()
    {
        using var s = await CreateAsync(fixture, role: "Owner");
        var running = await s.StartedAsync();
        var voided = await s.StartedAsync();
        await s.CompleteAsync(voided);
        await VoidAsync(s, voided);
        var audited = (await s.AuditAsync()).Count;

        await AssertErrorAsync(
            await CorrectAsync(s, running), HttpStatusCode.Conflict, "Pranje još nije naplaćeno.");
        await AssertErrorAsync(await CorrectAsync(s, voided), HttpStatusCode.Conflict, "Pranje je stornirano.");

        Assert.Equal(audited, (await s.AuditAsync()).Count);
    }

    // ---- who may ---------------------------------------------------------------------

    [Fact]
    public async Task Worker_account_needs_a_pin_and_an_active_worker()
    {
        using var s = await CreateAsync(fixture);
        var id = await s.StartedAsync();
        await s.CompleteAsync(id);

        s.UseStaffToken();
        await AssertErrorAsync(await CorrectAsync(s, id), HttpStatusCode.Forbidden, "Potreban je PIN radnika.");

        await s.EnterPinAsync(s.WorkerId);
        await s.ExecuteAsync(db => db.Workers.IgnoreQueryFilters().Single(w => w.Id == s.WorkerId).IsActive = false);
        await AssertErrorAsync(await CorrectAsync(s, id), HttpStatusCode.Forbidden, "Radnik više nije aktivan.");

        Assert.Equal(1000, Assert.Single(await s.WashesAsync()).PriceRsd);
        Assert.Equal(2, (await s.AuditAsync()).Count);
    }

    // Belgrade is UTC+1 in early March, so the day starts at 23:00Z.
    [Fact]
    public async Task Past_days_are_changed_only_by_the_owner()
    {
        var clock = new ManualTimeProvider { Now = At(9, 22, 30) };
        using var factory = fixture.Factory.WithWebHostBuilder(b =>
            b.ConfigureTestServices(x => x.AddSingleton<TimeProvider>(clock)));
        using var s = await CreateAsync(fixture, factory, role: "Owner");
        var yesterday = await s.StartedAsync();
        await s.CompleteAsync(yesterday);
        var finishedToday = await s.StartedAsync();
        var unfinished = await s.StartedAsync();
        clock.Now = At(9, 23, 0);
        await s.CompleteAsync(finishedToday);
        var audited = (await s.AuditAsync()).Count;

        await AssertErrorAsync(await CorrectAsync(s, yesterday), HttpStatusCode.Forbidden, PastDayError);
        Assert.Equal(audited, (await s.AuditAsync()).Count);

        // Completed today: the worker may, although it was started yesterday.
        Assert.Equal(HttpStatusCode.OK, (await CorrectAsync(s, finishedToday)).StatusCode);

        // The owner has no day limit, for a correction or a void.
        s.UseStaffToken();
        Assert.Equal(HttpStatusCode.OK, (await CorrectAsync(s, yesterday)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await VoidAsync(s, yesterday)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await VoidAsync(s, unfinished)).StatusCode);
        Assert.Equal(audited + 4, (await s.AuditAsync()).Count);
    }

    [Theory]
    [InlineData("Worker")]
    [InlineData("Owner")]
    public async Task Another_tenants_wash_is_404(string role)
    {
        using var a = await CreateAsync(fixture, role: role);
        using var b = await CreateAsync(fixture);
        var reservation = await b.ReserveTodayAsync();
        var foreign = await b.StartedAsync(reservation.Id);
        await b.CompleteAsync(foreign);
        if (role == "Owner") a.UseStaffToken();

        foreach (var id in new[] { foreign, Guid.NewGuid() })
        {
            // A worker is refused before the wash is looked up.
            if (role == "Owner")
                await AssertErrorAsync(await VoidAsync(a, id), HttpStatusCode.NotFound, "Pranje nije pronađeno.");
            else
                await AssertErrorAsync(await VoidAsync(a, id), HttpStatusCode.Forbidden, OwnerOnlyError);
            await AssertErrorAsync(await CorrectAsync(a, id), HttpStatusCode.NotFound, "Pranje nije pronađeno.");
        }

        var stored = Assert.Single(await b.WashesAsync());
        Assert.Null(stored.VoidedAt);
        Assert.Equal(1000, stored.PriceRsd);
        Assert.Equal(ReservationStatus.Completed, await b.StatusOfAsync(reservation));
        Assert.Equal(4, (await b.AuditAsync()).Count);
        Assert.Empty(await a.AuditAsync());
    }

    // ---- concurrency ------------------------------------------------------------------

    [Fact]
    public async Task Parallel_void_and_completion_end_voided()
    {
        using var s = await CreateAsync(fixture, role: "Owner");
        for (var i = 0; i < 5; i++)
        {
            var reservation = await s.ReserveTodayAsync();
            var id = await s.StartedAsync(reservation.Id);

            var complete = s.CompleteAsync(id);
            var voiding = VoidAsync(s, id);
            await Task.WhenAll(complete, voiding);

            Assert.Equal(HttpStatusCode.OK, (await voiding).StatusCode);
            Assert.Contains((await complete).StatusCode, new[] { HttpStatusCode.OK, HttpStatusCode.Conflict });
            var won = (await complete).StatusCode == HttpStatusCode.OK;
            var wash = Assert.Single(await s.WashesAsync(), w => w.Id == id);
            Assert.NotNull(wash.VoidedAt);
            Assert.Equal(won, wash.CompletedAt is not null);
            Assert.Equal(ReservationStatus.Confirmed, await s.StatusOfAsync(reservation));
            var rows = await s.AuditAsync();
            Assert.Single(rows, r => r.EntityId == id && r.Action == "wash.voided");
            Assert.Equal(won ? 1 : 0, rows.Count(r => r.EntityId == id && r.Action == "wash.completed"));
            Assert.Equal(won ? 3 : 2, rows.Count(r => r.EntityId == reservation.Id));
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Parallel_voids_record_one_change(bool sameReason)
    {
        using var s = await CreateAsync(fixture, role: "Owner");
        var reservation = await s.ReserveTodayAsync();
        var id = await s.StartedAsync(reservation.Id);

        var responses = await Task.WhenAll(
            Enumerable.Range(0, 5).Select(i => VoidAsync(s, id, sameReason ? "Greška" : $"Greška {i}")));

        Assert.Equal(sameReason ? 5 : 1, responses.Count(r => r.StatusCode == HttpStatusCode.OK));
        Assert.Equal(sameReason ? 0 : 4, responses.Count(r => r.StatusCode == HttpStatusCode.Conflict));
        var rows = await s.AuditAsync();
        Assert.Single(rows, r => r.Action == "wash.voided");
        Assert.Equal(4, rows.Count);
        Assert.Equal(ReservationStatus.Confirmed, await s.StatusOfAsync(reservation));
    }

    // ---- helpers --------------------------------------------------------------------

    // Sent with the account's own token, so the client keeps the terminal token.
    private static Task<HttpResponseMessage> VoidAsync(WashScenario s, Guid id, string? reason = "Greška")
    {
        var request = new HttpRequestMessage(HttpMethod.Post, $"/washes/{id}/void")
        {
            Content = JsonContent.Create(new { reason }),
        };
        request.Headers.Authorization = new("Bearer", s.StaffToken);
        return s.Client.SendAsync(request, Ct);
    }

    private static Task<HttpResponseMessage> CorrectAsync(
        WashScenario s, Guid id, int? paymentMethod = 1, decimal? priceRsd = 900, string? reason = "Izmena") =>
        s.Client.PatchAsJsonAsync($"/washes/{id}", new { paymentMethod, priceRsd, reason }, Ct);

    private static void AssertActor(AuditLog row, WashScenario s, bool byOwner)
    {
        Assert.Equal(s.Tenant.Id, row.TenantId);
        Assert.Equal(byOwner ? null : s.WorkerId, row.ActorWorkerId);
        Assert.Equal(s.UserId, row.ActorUserId);
    }

    private static void AssertStatusChange(AuditLog row, ReservationStatus from, ReservationStatus to)
    {
        Assert.Equal((int)from, Json(row.OldValue).GetProperty("status").GetInt32());
        Assert.Equal((int)to, Json(row.NewValue).GetProperty("status").GetInt32());
    }

    private static DateTimeOffset At(int day, int hour, int minute) =>
        new(2030, 3, day, hour, minute, 0, TimeSpan.Zero);

    private static JsonElement Json(string? value) => JsonDocument.Parse(value!).RootElement;

    // jsonb does not keep the key order.
    private static IEnumerable<string> Names(string? value) =>
        Json(value).EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal).ToList();
}
