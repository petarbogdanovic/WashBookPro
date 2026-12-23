using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// The owner's day: sums computed by hand, the Belgrade day, and what is flagged. The
// stats of the dashboard take their money from the same washes.
[Collection(ApiCollection.Name)]
public sealed class DailyReportTests(PostgresFixture fixture)
{
    private const string Day = "2030-01-15";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed record MixedDay(
        Guid Ana, Guid Wax, Guid Polish, Guid Unfinished, Guid Lowered, Guid WithExtras, Guid Corrected,
        Guid Voided, Guid Open);

    // Day before: one wash left open. On the day, by hand:
    //   Marko: 1000 cash, 700 cash (lowered), 1000 cash corrected to 800 card, 1000 voided
    //   Ana:   1000 card, 1000 + 300.50 + 700 = 2000.50 card, one still open
    private static async Task<MixedDay> ArrangeMixedDayAsync(OwnerDay d)
    {
        var ana = await d.S.CreateWorkerAsync("Ana");
        var wax = await d.ServiceAsync("Vosak", 300.50m);
        var polish = await d.ServiceAsync("Poliranje", 700);

        var unfinished = await d.StartAsync("2030-01-14T09:00:00Z");

        await d.WashAsync("2030-01-15T07:00:00Z", paymentMethod: 0, price: 1000);
        await d.WashAsync("2030-01-15T07:10:00Z", paymentMethod: 1, price: 1000, workerId: ana);

        var lowered = await d.StartAsync("2030-01-15T07:20:00Z");
        await d.CompleteAsync(lowered, 0, 700, "stalni kupac");

        var withExtras = await d.StartAsync("2030-01-15T07:30:00Z", ana);
        d.Clock.Set("2030-01-15T07:35:00Z");
        Assert.Equal(HttpStatusCode.OK, (await d.S.AddExtraAsync(withExtras, wax)).StatusCode);
        d.Clock.Set("2030-01-15T07:40:00Z");
        Assert.Equal(HttpStatusCode.OK, (await d.S.Client.PostAsJsonAsync(
            $"/washes/{withExtras}/complete",
            new { paymentMethod = 1, priceRsd = 2000.50m, extras = new[] { new { id = Guid.NewGuid(), serviceId = polish } } },
            Ct)).StatusCode);

        var corrected = await d.WashAsync("2030-01-15T07:50:00Z");
        await d.CorrectAsync("2030-01-15T08:00:00Z", corrected, 1, 800, "pogrešan unos");

        var voided = await d.WashAsync("2030-01-15T08:10:00Z");
        await d.VoidAsync("2030-01-15T08:20:00Z", voided, "dupli unos");

        var open = await d.StartAsync("2030-01-15T08:30:00Z", ana);
        return new MixedDay(ana, wax, polish, unfinished, lowered, withExtras, corrected, voided, open);
    }

    [Fact]
    public async Task A_mixed_day_adds_up()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var day = await ArrangeMixedDayAsync(d);

        var report = await d.ReportAsync(Day);

        Assert.Equal(
            ["date", "totals", "byWorker", "byService", "cash", "suggestedOpeningCashRsd", "attention"],
            report.Fields());
        Assert.Equal(Day, report.Text("date"));
        var totals = report.GetProperty("totals");
        Assert.Equal(
            ["count", "listRsd", "revenueRsd", "discountRsd", "cashRsd", "cardRsd", "inProgressCount", "voidedCount"],
            totals.Fields());
        Assert.Equal(
            [5m, 6000.50m, 5500.50m, 500m, 1700m, 3800.50m, 2m, 1m],
            totals.EnumerateObject().Select(p => p.Value.GetDecimal()));

        Assert.Equal(
            [(day.Ana, "Ana", 2, 3000.50m, 0m, 3000.50m), (d.S.WorkerId, "Marko", 3, 2500m, 1700m, 800m)],
            report.Items("byWorker").Select(w => (
                w.GetProperty("worker").GetProperty("id").GetGuid(),
                w.GetProperty("worker").Text("name")!,
                w.GetProperty("count").GetInt32(),
                w.Money("revenueRsd"), w.Money("cashRsd"), w.Money("cardRsd"))));
        Assert.Equal(
            [(d.S.Service.Id, 5, 5000m), (day.Polish, 1, 700m), (day.Wax, 1, 300.50m)],
            report.Items("byService").Select(s => (
                s.GetProperty("service").GetProperty("id").GetGuid(),
                s.GetProperty("count").GetInt32(),
                s.Money("listRsd"))));

        Assert.Equal(JsonValueKind.Null, report.GetProperty("cash").ValueKind);
        Assert.Equal(0, report.Money("suggestedOpeningCashRsd"));
    }

    [Fact]
    public async Task The_flagged_washes_of_a_mixed_day_in_time_order()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var day = await ArrangeMixedDayAsync(d);

        var items = (await d.ReportAsync(Day)).Items("attention");

        Assert.Equal(
            [
                ("unfinished", day.Unfinished, "Marko"),
                ("price_lowered", day.Lowered, "Marko"),
                ("extra_added", day.WithExtras, "Ana"),
                ("extra_added", day.WithExtras, "Ana"),
                ("price_lowered", day.Corrected, "Marko"),
                ("corrected", day.Corrected, null),
                ("voided", day.Voided, "Marko"),
                ("unfinished", day.Open, "Ana"),
            ],
            items.Select(i => (
                i.Text("kind")!,
                i.GetProperty("washId").GetGuid(),
                i.GetProperty("worker").ValueKind == JsonValueKind.Null
                    ? null
                    : i.GetProperty("worker").Text("name"))));
        Assert.Equal(
            [
                "Nije naplaćeno. Usluga: Test service, po cenovniku 1.000 RSD.",
                "Cenovnik 1.000, naplaćeno 700. Razlog: stalni kupac.",
                "+ Vosak 300,50 RSD",
                "+ Poliranje 700 RSD",
                "Cenovnik 1.000, naplaćeno 800. Razlog: pogrešan unos.",
                "Cena 1.000 → 800. Plaćanje: keš → kartica. Razlog: pogrešan unos.",
                "Stornirano pranje od 1.000 RSD (keš). Razlog: dupli unos.",
                "Nije naplaćeno. Usluga: Test service, po cenovniku 1.000 RSD.",
            ],
            items.Select(i => i.Text("text")));
        Assert.Equal(
            ["kind", "at", "washId", "reservationId", "plateNumber", "customerName", "customerPhone", "worker", "text"],
            items[0].Fields());
        Assert.All(items, i => Assert.EndsWith("Z", i.Text("at")));
        Assert.All(items, i => Assert.Equal("NS123AB", i.Text("plateNumber")));
    }

    [Fact]
    public async Task Plate_and_reservation_kinds_are_flagged_with_the_customer()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var other = await ReserveAsync(d, "2030-01-15T06:00:00Z", plate: "BG 111-AA");
        var same = await ReserveAsync(d, "2030-01-15T06:30:00Z", plate: "ns 123-ab");
        var noShow = await ReserveAsync(d, "2030-01-15T07:00:00Z", plate: "BG222BB");
        var late = await ReserveAsync(d, "2030-01-15T08:00:00Z");
        var early = await ReserveAsync(d, "2030-01-15T15:00:00Z");

        var wash = await d.StartAsync("2030-01-15T09:00:00Z", reservationId: other.Id);
        await d.CompleteAsync(wash);
        // A second bay is not needed: a wash is a fact, the schedule a plan.
        var matching = await d.StartAsync("2030-01-15T09:05:00Z", reservationId: same.Id);
        await d.CompleteAsync(matching);

        d.Clock.Set("2030-01-15T09:10:00Z");
        Assert.Equal(HttpStatusCode.NoContent,
            (await d.S.Client.PostAsync($"/reservations/{noShow.Id}/no-show", null, Ct)).StatusCode);
        d.Clock.Set("2030-01-15T09:20:00Z");
        foreach (var id in new[] { late.Id, early.Id })
            Assert.Equal(HttpStatusCode.NoContent, (await d.S.Client.DeleteAsync($"/reservations/{id}", Ct)).StatusCode);

        var items = (await d.ReportAsync(Day)).Items("attention");

        Assert.Equal(
            ["plate_differs", "no_show", "cancelled_after_start", "cancelled_same_day"],
            items.Select(i => i.Text("kind")));
        var plate = items[0];
        Assert.Equal(wash, plate.GetProperty("washId").GetGuid());
        Assert.Equal(other.Id, plate.GetProperty("reservationId").GetGuid());
        Assert.Equal("U rezervaciji: BG111AA, na pranju: NS123AB.", plate.Text("text"));

        var customers = await d.S.QueryAsync(db => db.Customers.IgnoreQueryFilters()
            .Where(c => c.TenantId == d.S.Tenant.Id).ToDictionaryAsync(c => c.Id, Ct));
        foreach (var (item, reservation, at, text) in new[]
        {
            (items[1], noShow, "2030-01-15T09:10:00Z", "Termin u 08:00. Usluga: Test service."),
            (items[2], late, "2030-01-15T09:20:00Z", "Termin u 09:00. Usluga: Test service."),
            (items[3], early, "2030-01-15T09:20:00Z", "Termin u 16:00, otkazano u 10:20. Usluga: Test service."),
        })
        {
            Assert.Equal(reservation.Id, item.GetProperty("reservationId").GetGuid());
            Assert.Equal(JsonValueKind.Null, item.GetProperty("washId").ValueKind);
            Assert.Equal(at, item.Text("at"));
            Assert.Equal(customers[reservation.CustomerId].Name, item.Text("customerName"));
            Assert.Equal(customers[reservation.CustomerId].Phone, item.Text("customerPhone"));
            Assert.Equal("Marko", item.GetProperty("worker").Text("name"));
            Assert.Equal(text, item.Text("text"));
        }
    }

    [Fact]
    public async Task A_quiet_day_flags_nothing_and_an_empty_one_is_all_zeros()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        await d.WashAsync("2030-01-15T09:00:00Z");

        var quiet = await d.ReportAsync(Day);
        var empty = await d.ReportAsync("2030-01-10");

        Assert.Empty(quiet.Items("attention"));
        Assert.Equal(1, quiet.GetProperty("totals").Money("count"));
        Assert.All(empty.GetProperty("totals").EnumerateObject(), p => Assert.Equal(0, p.Value.GetDecimal()));
        Assert.Empty(empty.Items("attention"));
        Assert.Empty(empty.Items("byWorker"));
        Assert.Empty(empty.Items("byService"));
    }

    [Theory]
    // Winter: the day ends at 23:00 UTC.
    [InlineData("2030-01-15", "2030-01-14T23:01:00Z", "2030-01-15T22:59:00Z", "2030-01-14T22:59:00Z", "2030-01-15T23:01:00Z")]
    // The clock goes forward: 23 hours, 23:00 UTC to 22:00 UTC.
    [InlineData("2030-03-31", "2030-03-30T23:01:00Z", "2030-03-31T21:59:00Z", "2030-03-30T22:59:00Z", "2030-03-31T22:01:00Z")]
    // The clock goes back: 25 hours, 22:00 UTC to 23:00 UTC.
    [InlineData("2030-10-27", "2030-10-26T22:01:00Z", "2030-10-27T22:59:00Z", "2030-10-26T21:59:00Z", "2030-10-27T23:01:00Z")]
    public async Task A_wash_belongs_to_the_Belgrade_day_it_was_completed(
        string date, string first, string last, string dayBefore, string dayAfter)
    {
        using var d = await OwnerDay.CreateAsync(fixture, first);
        await d.WashAsync(dayBefore, price: 100);
        await d.WashAsync(first, price: 200);
        await d.WashAsync(last, price: 400);
        await d.WashAsync(dayAfter, price: 800);

        var totals = (await d.ReportAsync(date)).GetProperty("totals");

        Assert.Equal((2m, 600m), (totals.Money("count"), totals.Money("revenueRsd")));
        var stats = (await d.StatsAsync(date)).GetProperty("today");
        Assert.Equal((2m, 600m), (stats.Money("completed"), stats.Money("revenueRsd")));
    }

    [Fact]
    public async Task A_wash_started_before_midnight_counts_on_the_day_it_was_charged()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        // 23:59 and 00:01 in Belgrade.
        var id = await d.StartAsync("2030-01-14T22:59:00Z");
        d.Clock.Set("2030-01-14T23:01:00Z");
        await d.CompleteAsync(id);

        Assert.Equal(0, (await d.ReportAsync("2030-01-14")).GetProperty("totals").Money("count"));
        Assert.Equal(1, (await d.ReportAsync(Day)).GetProperty("totals").Money("count"));
    }

    [Fact]
    public async Task A_later_correction_and_void_change_the_day_and_are_flagged_on_it()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var corrected = await d.WashAsync("2030-01-15T09:00:00Z");
        var voided = await d.WashAsync("2030-01-15T09:30:00Z");
        await d.SaveCashAsync(Day, 5000, 7000);

        await d.CorrectAsync("2030-01-16T09:00:00Z", corrected, 0, 1200, "doplata");
        await d.VoidAsync("2030-01-16T09:05:00Z", voided, "dupli unos");

        var report = await d.ReportAsync(Day);
        var cash = report.GetProperty("cash");
        Assert.Equal((6200m, 800m), (cash.Money("expectedCashRsd"), cash.Money("cashDifferenceRsd")));
        Assert.Equal(["corrected", "voided"], report.Items("attention").Select(i => i.Text("kind")));
        // Also on the day it was done.
        var next = await d.ReportAsync("2030-01-16");
        Assert.Equal(["corrected", "voided"], next.Items("attention").Select(i => i.Text("kind")));
        Assert.Equal(0, next.GetProperty("totals").Money("count"));
    }

    [Fact]
    public async Task Another_tenants_day_is_not_in_the_sums_or_flags()
    {
        using var a = await OwnerDay.CreateAsync(fixture);
        using var b = await OwnerDay.CreateAsync(fixture);
        await ArrangeMixedDayAsync(b);
        await b.SaveCashAsync(Day, 5000, 7000);
        await b.SaveCashAsync("2030-01-14", 900, 900);
        var own = await a.WashAsync("2030-01-15T09:00:00Z", price: 900);

        var report = await a.ReportAsync(Day);

        Assert.Equal(900, report.GetProperty("totals").Money("revenueRsd"));
        Assert.Equal(1, report.GetProperty("totals").Money("count"));
        Assert.Equal(0, report.GetProperty("totals").Money("voidedCount"));
        Assert.Equal(0, report.GetProperty("totals").Money("inProgressCount"));
        Assert.Single(report.Items("byWorker"));
        Assert.Single(report.Items("byService"));
        Assert.Equal(own, Assert.Single(report.Items("attention")).GetProperty("washId").GetGuid());
        Assert.Equal(JsonValueKind.Null, report.GetProperty("cash").ValueKind);
        Assert.Equal(0, report.Money("suggestedOpeningCashRsd"));
    }

    // A wash gets an extra and is charged while the report is being read, just before the
    // named table is first queried: after the sums, and inside the list of flags.
    [Theory]
    [InlineData("\"CashCounts\"")]
    [InlineData("\"AuditLogs\"")]
    public async Task A_change_made_while_the_report_is_read_is_not_half_in_it(string table)
    {
        var clock = new MovableClock("2030-01-15T09:00:00Z");
        var write = new WriteBeforeQuery(table);
        using var factory = clock.Factory(fixture).WithWebHostBuilder(b => b.ConfigureTestServices(
            x => x.ConfigureDbContext<AppDbContext>(o => o.AddInterceptors(write))));
        using var s = await WashScenario.CreateAsync(fixture, factory, role: "Owner");
        var id = await s.StartedAsync();
        var extra = await s.Data.CreateServiceAsync(s.Tenant.Id, 15);
        s.UseStaffToken();
        write.Arm(() => s.ExecuteAsync(db =>
        {
            var wash = db.Washes.IgnoreQueryFilters().Single(w => w.Id == id);
            var extraId = Guid.NewGuid();
            db.WashExtras.Add(new WashExtra
            {
                Id = extraId, TenantId = s.Tenant.Id, WashId = id, ServiceId = extra.Id, PriceRsd = 500,
                AddedByWorkerId = s.WorkerId, AddedAt = clock.GetUtcNow().UtcDateTime,
            });
            wash.ListPriceRsd += 500;
            wash.CompletedAt = clock.GetUtcNow().UtcDateTime;
            wash.CompletedByWorkerId = s.WorkerId;
            wash.PriceRsd = 700;
            wash.PaymentMethod = PaymentMethod.Cash;
            db.AuditLogs.Add(new AuditLog
            {
                Id = Guid.NewGuid(), TenantId = s.Tenant.Id, EntityType = "Wash", EntityId = id,
                Action = "wash.extra_added", At = clock.GetUtcNow().UtcDateTime,
                NewValue = $$"""{"serviceId":"{{extra.Id}}"}""",
            });
        }));

        var during = await s.Client.GetFromJsonAsync<JsonElement>($"/reports/daily?date={Day}", Ct);
        var after = await s.Client.GetFromJsonAsync<JsonElement>($"/reports/daily?date={Day}", Ct);

        Assert.True(write.Done);
        Assert.Equal(0, during.GetProperty("totals").Money("count"));
        Assert.Equal(1, during.GetProperty("totals").Money("inProgressCount"));
        Assert.Equal(["unfinished"], during.Items("attention").Select(i => i.Text("kind")));
        Assert.Equal(1, after.GetProperty("totals").Money("count"));
        Assert.Equal(["extra_added", "price_lowered"], after.Items("attention").Select(i => i.Text("kind")).Order());
    }

    // Runs a change, on a connection of its own, before the first query of a table.
    private sealed class WriteBeforeQuery(string table) : DbCommandInterceptor
    {
        private Func<Task>? _change;

        public bool Done { get; private set; }

        public void Arm(Func<Task> change) => _change = change;

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (_change is { } change && command.CommandText.Contains(table, StringComparison.Ordinal))
            {
                _change = null;
                await change();
                Done = true;
            }

            return result;
        }
    }

    [Theory]
    [InlineData("")]
    [InlineData("?date=15.01.2030")]
    [InlineData("?date=0001-01-01")]
    public async Task A_missing_or_unreadable_date_is_400(string query)
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        d.S.UseStaffToken();

        var response = await d.S.Client.GetAsync("/reports/daily" + query, Ct);

        await WashScenario.AssertErrorAsync(response, HttpStatusCode.BadRequest, "Unesite datum u formatu GGGG-MM-DD.");
    }

    [Fact]
    public async Task Stats_count_completed_washes_at_what_was_charged_by_completion_day()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        // Marked completed without a wash: no money came in.
        await ReserveAsync(d, "2030-01-15T06:00:00Z", status: ReservationStatus.Completed);
        await d.WashAsync("2029-12-31T22:59:00Z", price: 100);
        await d.WashAsync("2029-12-31T23:01:00Z", price: 200);
        await d.WashAsync("2030-01-15T09:00:00Z", price: 700);
        var voided = await d.WashAsync("2030-01-15T09:10:00Z");
        await d.VoidAsync("2030-01-15T09:20:00Z", voided, "greška");
        await d.StartAsync("2030-01-15T09:30:00Z");
        // A later price change does not rewrite history.
        await d.S.ExecuteAsync(db =>
            db.Services.IgnoreQueryFilters().Single(x => x.Id == d.S.Service.Id).PriceRsd = 9000);

        var stats = await d.StatsAsync(Day);

        Assert.Equal(["total", "completed", "cancelled", "pending", "revenueRsd"], stats.GetProperty("today").Fields());
        Assert.Equal(["total", "completed", "revenueRsd"], stats.GetProperty("month").Fields());
        var today = stats.GetProperty("today");
        Assert.Equal((1m, 1m, 700m), (today.Money("total"), today.Money("completed"), today.Money("revenueRsd")));
        var month = stats.GetProperty("month");
        Assert.Equal((1m, 2m, 900m), (month.Money("total"), month.Money("completed"), month.Money("revenueRsd")));
    }

    [Fact]
    public async Task A_reservation_whose_time_passed_without_a_wash_or_a_no_show_is_unresolved()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var pending = await ReserveAsync(d, "2030-01-15T06:00:00Z", status: ReservationStatus.Pending);
        var confirmed = await ReserveAsync(d, "2030-01-15T06:30:00Z", plate: "BG222BB");
        var voided = await ReserveAsync(d, "2030-01-15T07:00:00Z");
        var finished = await ReserveAsync(d, "2030-01-15T07:30:00Z");
        var running = await ReserveAsync(d, "2030-01-15T08:00:00Z");
        var noShow = await ReserveAsync(d, "2030-01-15T08:30:00Z");
        await ReserveAsync(d, "2030-01-15T08:45:00Z", status: ReservationStatus.Cancelled);
        // Ends at 12:00, and later than that.
        var ending = await ReserveAsync(d, "2030-01-15T11:30:00Z");
        await ReserveAsync(d, "2030-01-15T15:00:00Z");

        var wash = await d.StartAsync("2030-01-15T09:00:00Z", reservationId: voided.Id);
        await d.CompleteAsync(wash);
        await d.VoidAsync("2030-01-15T09:05:00Z", wash, "greška");
        await d.CompleteAsync(await d.StartAsync("2030-01-15T09:10:00Z", reservationId: finished.Id));
        await d.StartAsync("2030-01-15T09:20:00Z", reservationId: running.Id);
        d.Clock.Set("2030-01-15T09:30:00Z");
        Assert.Equal(HttpStatusCode.NoContent,
            (await d.S.Client.PostAsync($"/reservations/{noShow.Id}/no-show", null, Ct)).StatusCode);
        // The list price of today, not of the day it was booked.
        await d.S.ExecuteAsync(db =>
            db.Services.IgnoreQueryFilters().Single(x => x.Id == d.S.Service.Id).PriceRsd = 3000);

        d.Clock.Set("2030-01-15T12:00:00Z");
        var items = Unresolved(await d.ReportAsync(Day));

        Assert.Equal([pending.Id, confirmed.Id, voided.Id], items.Select(i => i.GetProperty("reservationId").GetGuid()));
        var customer = await d.S.QueryAsync(db =>
            db.Customers.IgnoreQueryFilters().SingleAsync(c => c.Id == confirmed.CustomerId, Ct));
        var item = items[1];
        Assert.Equal("2030-01-15T06:30:00Z", item.Text("at"));
        Assert.Equal(JsonValueKind.Null, item.GetProperty("washId").ValueKind);
        Assert.Equal(JsonValueKind.Null, item.GetProperty("worker").ValueKind);
        Assert.Equal("BG222BB", item.Text("plateNumber"));
        Assert.Equal((customer.Name, customer.Phone), (item.Text("customerName"), item.Text("customerPhone")));
        Assert.Equal(
            "Termin u 07:30. Usluga: Test service, 3.000 RSD. Nema pranja ni „Nije došao“.", item.Text("text"));

        d.Clock.Set("2030-01-15T12:00:01Z");
        Assert.Equal(
            ending.Id, Unresolved(await d.ReportAsync(Day))[^1].GetProperty("reservationId").GetGuid());
    }

    [Theory]
    // Winter, the clock going forward (23 hours) and back (25 hours).
    [InlineData("2030-01-15", "2030-01-14T23:00:00Z", "2030-01-15T22:59:00Z", "2030-01-14T22:59:00Z", "2030-01-15T23:00:00Z")]
    [InlineData("2030-03-31", "2030-03-30T23:00:00Z", "2030-03-31T21:59:00Z", "2030-03-30T22:59:00Z", "2030-03-31T22:00:00Z")]
    [InlineData("2030-10-27", "2030-10-26T22:00:00Z", "2030-10-27T22:59:00Z", "2030-10-26T21:59:00Z", "2030-10-27T23:00:00Z")]
    public async Task An_unresolved_reservation_belongs_to_the_Belgrade_day_of_its_slot(
        string date, string first, string last, string dayBefore, string dayAfter)
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        foreach (var startsAt in new[] { dayBefore, first, last, dayAfter })
            await ReserveAsync(d, startsAt);
        d.Clock.Set("2030-11-01T00:00:00Z");

        var items = Unresolved(await d.ReportAsync(date));

        Assert.Equal([first, last], items.Select(i => i.Text("at")));
        Assert.Equal(["Termin u 00:00", "Termin u 23:59"], items.Select(i => i.Text("text")!.Split('.')[0]));
    }

    [Fact]
    public async Task Another_tenants_unresolved_reservation_is_not_flagged()
    {
        using var a = await OwnerDay.CreateAsync(fixture);
        using var b = await OwnerDay.CreateAsync(fixture);
        var foreign = await ReserveAsync(b, "2030-01-15T06:00:00Z");
        a.Clock.Set("2030-01-15T12:00:00Z");
        b.Clock.Set("2030-01-15T12:00:00Z");

        Assert.Empty((await a.ReportAsync(Day)).Items("attention"));
        Assert.Equal(
            foreign.Id, Assert.Single(Unresolved(await b.ReportAsync(Day))).GetProperty("reservationId").GetGuid());
    }

    [Theory]
    // The first minute of the Belgrade day of the slot, and the last one before it.
    [InlineData("2030-01-15", "2030-01-14T23:00:00Z", "2030-01-14T22:59:00Z")]
    [InlineData("2030-03-31", "2030-03-30T23:00:00Z", "2030-03-30T22:59:00Z")]
    [InlineData("2030-10-27", "2030-10-26T22:00:00Z", "2030-10-26T21:59:00Z")]
    public async Task A_cancellation_is_flagged_by_when_it_was_made_unless_the_owner_made_it(
        string date, string sameDay, string dayBefore)
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var byWorker = await ReserveAsync(d, $"{date}T10:00:00Z");
        var byOwner = await ReserveAsync(d, $"{date}T11:00:00Z");
        var early = await ReserveAsync(d, $"{date}T12:00:00Z");

        d.Clock.Set(dayBefore);
        await CancelAsync(early);
        d.Clock.Set(sameDay);
        await CancelAsync(byWorker);
        d.S.UseStaffToken();
        await CancelAsync(byOwner);

        var items = (await d.ReportAsync(date)).Items("attention");
        Assert.Equal(
            [("cancelled_before_day", early.Id), ("cancelled_same_day", byWorker.Id)],
            items.Select(i => (i.Text("kind")!, i.GetProperty("reservationId").GetGuid())));
        var item = items[1];
        Assert.Equal("cancelled_same_day", item.Text("kind"));
        Assert.Equal(byWorker.Id, item.GetProperty("reservationId").GetGuid());
        Assert.Equal(sameDay, item.Text("at"));
        Assert.Equal("Marko", item.GetProperty("worker").Text("name"));
        Assert.Contains(", otkazano u 00:00. Usluga: Test service.", item.Text("text"));

        async Task CancelAsync(Reservation reservation) => Assert.Equal(
            HttpStatusCode.NoContent,
            (await d.S.Client.DeleteAsync($"/reservations/{reservation.Id}", Ct)).StatusCode);
    }

    // The shared account without a PIN is not the owner.
    [Fact]
    public async Task A_cancellation_by_the_terminal_account_is_flagged_without_a_worker()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var reservation = await ReserveAsync(d, "2030-01-15T10:00:00Z");
        var account = await d.S.Data.CreateUserAsync(d.S.Tenant.Id, "Worker");
        using var clockFactory = d.Clock.Factory(fixture);
        using var terminal = clockFactory.CreateClient();
        terminal.DefaultRequestHeaders.Authorization = new("Bearer", await d.S.Data.LoginAsync(terminal, account));
        Assert.Equal(
            HttpStatusCode.NoContent,
            (await terminal.DeleteAsync($"/reservations/{reservation.Id}", Ct)).StatusCode);

        var item = Assert.Single((await d.ReportAsync(Day)).Items("attention"));

        Assert.Equal("cancelled_same_day", item.Text("kind"));
        Assert.Equal(JsonValueKind.Null, item.GetProperty("worker").ValueKind);
    }

    [Fact]
    public async Task A_cancellation_days_before_the_slot_is_flagged_with_its_date_and_time()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var reservation = await ReserveAsync(d, "2030-01-15T09:00:00Z");
        d.Clock.Set("2030-01-11T19:00:00Z");
        Assert.Equal(
            HttpStatusCode.NoContent,
            (await d.S.Client.DeleteAsync($"/reservations/{reservation.Id}", Ct)).StatusCode);

        var item = Assert.Single((await d.ReportAsync(Day)).Items("attention"));

        Assert.Equal("cancelled_before_day", item.Text("kind"));
        Assert.Equal(reservation.Id, item.GetProperty("reservationId").GetGuid());
        Assert.Equal("2030-01-11T19:00:00Z", item.Text("at"));
        Assert.Equal("Marko", item.GetProperty("worker").Text("name"));
        Assert.Equal(
            "Termin u 10:00, otkazano 11. januar 2030. u 20:00. Usluga: Test service.", item.Text("text"));
        // It belongs to the day of the slot, not to the day it was made.
        Assert.Empty((await d.ReportAsync("2030-01-11")).Items("attention"));
    }

    [Fact]
    public async Task A_cancellation_by_the_owner_before_the_day_of_the_slot_is_not_listed()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var byOwner = await ReserveAsync(d, "2030-01-15T09:00:00Z");
        var byWorker = await ReserveAsync(d, "2030-01-15T10:00:00Z");
        d.Clock.Set("2030-01-11T19:00:00Z");
        Assert.Equal(
            HttpStatusCode.NoContent,
            (await d.S.Client.DeleteAsync($"/reservations/{byWorker.Id}", Ct)).StatusCode);
        d.S.UseStaffToken();
        Assert.Equal(
            HttpStatusCode.NoContent,
            (await d.S.Client.DeleteAsync($"/reservations/{byOwner.Id}", Ct)).StatusCode);

        var item = Assert.Single((await d.ReportAsync(Day)).Items("attention"));

        Assert.Equal(byWorker.Id, item.GetProperty("reservationId").GetGuid());
    }

    [Fact]
    public async Task An_earlier_cancellation_by_the_terminal_account_is_listed_without_a_worker()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var reservation = await ReserveAsync(d, "2030-01-15T10:00:00Z");
        var account = await d.S.Data.CreateUserAsync(d.S.Tenant.Id, "Worker");
        d.Clock.Set("2030-01-12T09:00:00Z");
        using var clockFactory = d.Clock.Factory(fixture);
        using var terminal = clockFactory.CreateClient();
        terminal.DefaultRequestHeaders.Authorization = new("Bearer", await d.S.Data.LoginAsync(terminal, account));
        Assert.Equal(
            HttpStatusCode.NoContent,
            (await terminal.DeleteAsync($"/reservations/{reservation.Id}", Ct)).StatusCode);

        var item = Assert.Single((await d.ReportAsync(Day)).Items("attention"));

        Assert.Equal("cancelled_before_day", item.Text("kind"));
        Assert.Equal(JsonValueKind.Null, item.GetProperty("worker").ValueKind);
    }

    [Fact]
    public async Task Another_tenants_earlier_cancellation_is_never_listed()
    {
        using var a = await OwnerDay.CreateAsync(fixture);
        using var b = await OwnerDay.CreateAsync(fixture);
        var foreign = await ReserveAsync(b, "2030-01-15T10:00:00Z");
        b.Clock.Set("2030-01-12T09:00:00Z");
        Assert.Equal(
            HttpStatusCode.NoContent,
            (await b.S.Client.DeleteAsync($"/reservations/{foreign.Id}", Ct)).StatusCode);

        Assert.Empty((await a.ReportAsync(Day)).Items("attention"));
        Assert.Equal(
            foreign.Id,
            Assert.Single((await b.ReportAsync(Day)).Items("attention")).GetProperty("reservationId").GetGuid());
    }

    private static List<JsonElement> Unresolved(JsonElement report) =>
        report.Items("attention").Where(i => i.Text("kind") == "reservation_unresolved").ToList();

    private static async Task<Reservation> ReserveAsync(
        OwnerDay d, string startsAt, string? plate = null, ReservationStatus status = ReservationStatus.Confirmed)
    {
        var start = MovableClock.Utc(startsAt);
        var reservation = await d.S.Data.CreateReservationAsync(
            d.S.Tenant.Id, d.S.Bay.Id, d.S.Service.Id, start, start.AddMinutes(30), status);
        if (plate is not null)
        {
            await d.S.ExecuteAsync(db =>
                db.Reservations.IgnoreQueryFilters().Single(r => r.Id == reservation.Id).PlateNumber = plate);
        }

        return reservation;
    }
}
