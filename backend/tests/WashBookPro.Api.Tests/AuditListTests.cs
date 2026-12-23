using System.Net;
using System.Text.Json;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// The change history the owner reads.
[Collection(ApiCollection.Name)]
public sealed class AuditListTests(PostgresFixture fixture)
{
    private const string Day = "2030-01-15";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static (string Field, string? Old, string? New)[] Changes(JsonElement item) => item.Items("changes")
        .Select(c => (c.Text("field")!, Raw(c, "old"), Raw(c, "new")))
        .OrderBy(c => c.Item1, StringComparer.Ordinal)
        .ToArray();

    private static string? Raw(JsonElement change, string name) =>
        change.GetProperty(name) is { ValueKind: not JsonValueKind.Null } v ? v.ToString() : null;

    [Fact]
    public async Task Rows_are_newest_first_with_names_in_place_of_ids()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var wax = await d.ServiceAsync("Vosak", 500);
        var id = await d.StartAsync("2030-01-15T09:00:00Z");
        d.Clock.Set("2030-01-15T09:05:00Z");
        Assert.Equal(HttpStatusCode.OK, (await d.S.AddExtraAsync(id, wax)).StatusCode);
        d.Clock.Set("2030-01-15T09:10:00Z");
        await d.CompleteAsync(id, 0, 1500);
        await d.CorrectAsync("2030-01-15T09:20:00Z", id, 1, 1500, "kartica");

        var page = await d.AuditAsync(Day);

        Assert.Equal(["items", "next"], page.Fields());
        Assert.Equal(JsonValueKind.Null, page.GetProperty("next").ValueKind);
        var items = page.Items("items");
        Assert.Equal(
            ["wash.corrected", "wash.completed", "wash.extra_added", "wash.started"],
            items.Select(i => i.Text("action")));
        Assert.Equal(["id", "at", "action", "important", "actor", "subject", "changes", "reason"], items[0].Fields());
        Assert.All(items, i =>
        {
            Assert.EndsWith("Z", i.Text("at"));
            Assert.Equal("Wash", i.GetProperty("subject").Text("type"));
            Assert.Equal(id, i.GetProperty("subject").GetProperty("id").GetGuid());
            Assert.Equal("NS123AB", i.GetProperty("subject").Text("label"));
        });
        Assert.Equal([true, false, true, false], items.Select(i => i.GetProperty("important").GetBoolean()));
        Assert.Equal(("owner", null), Actor(items[0]));
        Assert.Equal(("worker", "Marko"), Actor(items[1]));
        Assert.Equal("kartica", items[0].Text("reason"));
        Assert.Equal([("paymentMethod", "0", "1")], Changes(items[0]));
        Assert.Equal(
            [("listPriceRsd", "1000.00", "1500.00"), ("priceRsd", null, "500"), ("serviceName", null, "Vosak")],
            Changes(items[2]));
        var started = Changes(items[3]);
        Assert.Contains(("bayName", null, "Boks 1"), started);
        Assert.Contains(("serviceName", null, "Test service"), started);
        Assert.Contains(("workerName", null, "Marko"), started);
        Assert.DoesNotContain(started, c => c.Field.EndsWith("Id", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Important_keeps_what_can_cost_money()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var lowered = await d.StartAsync("2030-01-15T09:00:00Z");
        await d.CompleteAsync(lowered, 0, 600, "popust");
        var voided = await d.WashAsync("2030-01-15T09:01:00Z");
        await d.VoidAsync("2030-01-15T09:02:00Z", voided, "greška");
        var cancelled = await d.S.ReserveAsync();
        d.Clock.Set("2030-01-15T09:03:00Z");
        Assert.Equal(HttpStatusCode.NoContent,
            (await d.S.Client.DeleteAsync($"/reservations/{cancelled.Id}", Ct)).StatusCode);
        d.Clock.Set("2030-01-15T09:04:00Z");
        await d.SaveCashAsync(Day, 100, 200);
        // Locks the worker on the tablet.
        d.Clock.Set("2030-01-15T09:05:00Z");
        for (var attempt = 0; attempt < 5; attempt++)
        {
            await System.Net.Http.Json.HttpClientJsonExtensions.PostAsJsonAsync(
                d.S.Client, "/terminal/session", new { workerId = d.S.WorkerId, pin = "0000" }, Ct);
        }

        var all = (await d.AuditAsync(Day)).Items("items");
        var important = (await d.AuditAsync(Day, important: true)).Items("items");

        Assert.Equal(
            ["worker.locked", "cash.saved", "reservation.status", "wash.voided", "wash.completed"],
            important.Select(i => i.Text("action")));
        Assert.All(important, i => Assert.True(i.GetProperty("important").GetBoolean()));
        Assert.Equal(
            important.Select(i => i.GetProperty("id").GetGuid()),
            all.Where(i => i.GetProperty("important").GetBoolean()).Select(i => i.GetProperty("id").GetGuid()));
        Assert.True(all.Count > important.Count);

        var locked = important[0];
        Assert.Equal(("terminal", null), Actor(locked));
        Assert.Equal("Marko", locked.GetProperty("subject").Text("label"));
        Assert.DoesNotContain("pin", locked.ToString(), StringComparison.OrdinalIgnoreCase);
        var cash = important[1];
        Assert.Equal("CashCount", cash.GetProperty("subject").Text("type"));
        Assert.Equal("utorak, 15. januar 2030.", cash.GetProperty("subject").Text("label"));
        Assert.Contains(("countedCashRsd", null, "200"), Changes(cash));
        var reservation = important[2];
        Assert.Equal("Seed", reservation.GetProperty("subject").Text("label"));
        Assert.Equal([("status", "1", "4")], Changes(reservation));
    }

    [Fact]
    public async Task A_repeated_cash_save_lists_only_what_changed()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        await d.SaveCashAsync(Day, 100, 200, note: "a");
        d.Clock.Set("2030-01-15T10:00:00Z");
        await d.SaveCashAsync(Day, 100, 250);

        var latest = (await d.AuditAsync(Day)).Items("items")[0];

        Assert.Equal([("countedCashRsd", "200.00", "250"), ("note", "a", null)], Changes(latest));
    }

    [Fact]
    public async Task Pages_of_50_cover_every_row_once_also_at_the_same_time()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        var same = MovableClock.Utc("2030-01-15T12:00:00Z");
        var ids = new List<Guid>();
        await d.S.ExecuteAsync(db =>
        {
            for (var i = 0; i < 120; i++)
            {
                var id = Guid.NewGuid();
                ids.Add(id);
                // 110 rows share one instant, ten are older.
                db.AuditLogs.Add(Row(d, id, i < 110 ? same : same.AddMinutes(-i)));
            }

            // The Belgrade days before and after are not listed.
            db.AuditLogs.Add(Row(d, Guid.NewGuid(), MovableClock.Utc("2030-01-14T22:59:00Z")));
            db.AuditLogs.Add(Row(d, Guid.NewGuid(), MovableClock.Utc("2030-01-15T23:00:00Z")));
        });

        var seen = new List<Guid>();
        var sizes = new List<int>();
        string? before = null;
        do
        {
            var page = await d.AuditAsync(Day, before: before);
            var items = page.Items("items");
            sizes.Add(items.Count);
            seen.AddRange(items.Select(i => i.GetProperty("id").GetGuid()));
            before = page.Text("next");
        } while (before is not null);

        Assert.Equal([50, 50, 20], sizes);
        Assert.Equal(ids.Order(), seen.Order());
    }

    [Theory]
    [InlineData("?date=2030-01-15&before=abc", "Neispravna oznaka stranice.")]
    [InlineData("?date=2030-01-15&before=99999999999999999999_00000000000000000000000000000000", "Neispravna oznaka stranice.")]
    [InlineData("?important=true", "Unesite datum u formatu GGGG-MM-DD.")]
    public async Task A_bad_cursor_or_date_is_400(string query, string error)
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        d.S.UseStaffToken();

        var response = await d.S.Client.GetAsync("/audit" + query, Ct);

        await WashScenario.AssertErrorAsync(response, HttpStatusCode.BadRequest, error);
    }

    [Fact]
    public async Task Another_tenants_rows_and_names_never_appear()
    {
        using var a = await OwnerDay.CreateAsync(fixture);
        using var b = await OwnerDay.CreateAsync(fixture);
        var foreign = await b.WashAsync("2030-01-15T09:00:00Z");
        await b.SaveCashAsync(Day, 1, 2);

        Assert.Empty((await a.AuditAsync(Day)).Items("items"));

        // A row of A that points at records of B gets no names from them.
        await a.S.ExecuteAsync(db => db.AuditLogs.Add(new AuditLog
        {
            Id = Guid.NewGuid(),
            TenantId = a.S.Tenant.Id,
            EntityType = "Wash",
            EntityId = foreign,
            Action = "wash.started",
            ActorWorkerId = b.S.WorkerId,
            At = MovableClock.Utc("2030-01-15T09:00:00Z"),
            NewValue = $$"""{"bayId":"{{b.S.Bay.Id}}","serviceId":"{{b.S.Service.Id}}"}""",
        }));

        var item = Assert.Single((await a.AuditAsync(Day)).Items("items"));

        Assert.Equal(("worker", null), Actor(item));
        Assert.Equal(JsonValueKind.Null, item.GetProperty("subject").GetProperty("label").ValueKind);
        Assert.Equal([("bayName", null, null), ("serviceName", null, null)], Changes(item));
    }

    private static (string Kind, string? Name) Actor(JsonElement item) =>
        (item.GetProperty("actor").Text("kind")!, item.GetProperty("actor").Text("name"));

    private static AuditLog Row(OwnerDay d, Guid id, DateTime at) => new()
    {
        Id = id,
        TenantId = d.S.Tenant.Id,
        EntityType = "Wash",
        EntityId = Guid.NewGuid(),
        Action = "wash.started",
        At = at,
    };
}
