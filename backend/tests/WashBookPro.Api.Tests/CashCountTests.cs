using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Modules.Reports.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// The owner's cash count of a day.
[Collection(ApiCollection.Name)]
public sealed class CashCountTests(PostgresFixture fixture)
{
    private const string Day = "2030-01-15";
    private const string AmountError = "Unesite ispravan iznos (od 0 do 10.000.000, najviše dve decimale).";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<List<CashCount>> CountsAsync(OwnerDay d) => d.S.QueryAsync(db =>
        db.CashCounts.IgnoreQueryFilters().Where(c => c.TenantId == d.S.Tenant.Id).ToListAsync(Ct));

    [Fact]
    public async Task A_count_is_compared_with_the_washes_and_returned_by_the_report()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        await d.WashAsync("2030-01-15T08:00:00Z", paymentMethod: 0, price: 900.50m);
        await d.WashAsync("2030-01-15T08:10:00Z", paymentMethod: 1, price: 1000);
        d.Clock.Set("2030-01-15T17:00:00Z");

        var saved = await d.SaveCashAsync(Day, 5000, 5400.50m, 1100, "  manjak sitnine ");

        Assert.Equal(
            ["openingCashRsd", "countedCashRsd", "posCardRsd", "note", "savedAt", "expectedCashRsd",
                "cashDifferenceRsd", "cardDifferenceRsd"],
            saved.Fields());
        Assert.Equal(5900.50m, saved.Money("expectedCashRsd"));
        Assert.Equal(-500m, saved.Money("cashDifferenceRsd"));
        Assert.Equal(100m, saved.Money("cardDifferenceRsd"));
        Assert.Equal("manjak sitnine", saved.Text("note"));
        Assert.Equal("2030-01-15T17:00:00Z", saved.Text("savedAt"));
        var read = (await d.ReportAsync(Day)).GetProperty("cash");
        Assert.True(JsonElement.DeepEquals(saved, read), $"{saved} / {read}");
        var row = Assert.Single(await CountsAsync(d));
        Assert.Equal(d.S.UserId, row.SavedByUserId);
    }

    [Fact]
    public async Task Saving_again_replaces_the_count_and_keeps_the_old_values_in_the_audit()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        await d.SaveCashAsync(Day, 5000, 5000, 100, "prvo");
        d.Clock.Set("2030-01-15T10:00:00Z");

        var second = await d.SaveCashAsync(Day, 4000, 4100);

        Assert.Equal(JsonValueKind.Null, second.GetProperty("posCardRsd").ValueKind);
        Assert.Equal(JsonValueKind.Null, second.GetProperty("cardDifferenceRsd").ValueKind);
        Assert.Equal(JsonValueKind.Null, second.GetProperty("note").ValueKind);
        var row = Assert.Single(await CountsAsync(d));
        Assert.Equal((4000m, 4100m), (row.OpeningCashRsd, row.CountedCashRsd));
        var audit = await d.S.AuditAsync();
        Assert.Equal(["cash.saved", "cash.saved"], audit.Select(a => a.Action));
        Assert.All(audit, a => Assert.Equal(("CashCount", row.Id, (Guid?)d.S.UserId, (Guid?)null),
            (a.EntityType, a.EntityId, a.ActorUserId, a.ActorWorkerId)));
        Assert.Null(audit[0].OldValue);
        using var old = JsonDocument.Parse(audit[1].OldValue!);
        using var @new = JsonDocument.Parse(audit[1].NewValue!);
        Assert.Equal(5000, old.RootElement.Money("openingCashRsd"));
        Assert.Equal(100, old.RootElement.Money("posCardRsd"));
        Assert.Equal("prvo", old.RootElement.Text("note"));
        Assert.Equal(4000, @new.RootElement.Money("openingCashRsd"));
        Assert.False(@new.RootElement.TryGetProperty("posCardRsd", out _));
    }

    [Fact]
    public async Task The_suggested_opening_is_that_of_the_latest_earlier_count()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        await d.SaveCashAsync("2030-01-10", 1000, 1500);
        await d.SaveCashAsync("2030-01-12", 2000, 2500);
        await d.SaveCashAsync(Day, 3000, 3000);

        Assert.Equal(0, (await d.ReportAsync("2030-01-10")).Money("suggestedOpeningCashRsd"));
        Assert.Equal(1000, (await d.ReportAsync("2030-01-12")).Money("suggestedOpeningCashRsd"));
        Assert.Equal(2000, (await d.ReportAsync(Day)).Money("suggestedOpeningCashRsd"));
        Assert.Equal(3000, (await d.ReportAsync("2030-02-01")).Money("suggestedOpeningCashRsd"));
    }

    [Theory]
    [InlineData(null, "1")]
    [InlineData("1", null)]
    [InlineData("-1", "1")]
    [InlineData("1", "10000000.01")]
    [InlineData("1", "1.001")]
    [InlineData("1", "1", "-0.01")]
    public async Task An_amount_out_of_range_is_400_and_nothing_is_written(
        string? opening, string? counted, string? pos = null)
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        static decimal? Parse(string? v) =>
            v is null ? null : decimal.Parse(v, System.Globalization.CultureInfo.InvariantCulture);

        var response = await d.PutCashAsync(Day, Parse(opening), Parse(counted), Parse(pos));

        await WashScenario.AssertErrorAsync(response, HttpStatusCode.BadRequest, AmountError);
        Assert.Empty(await CountsAsync(d));
        Assert.Empty(await d.S.AuditAsync());
    }

    [Fact]
    public async Task The_limits_themselves_are_accepted()
    {
        using var d = await OwnerDay.CreateAsync(fixture);

        var saved = await d.SaveCashAsync(Day, 0, 10_000_000, 10_000_000, new string('a', 500));

        Assert.Equal(10_000_000, saved.Money("cashDifferenceRsd"));
    }

    [Fact]
    public async Task A_long_note_an_unreadable_date_and_a_future_day_are_400()
    {
        // 00:30 on the 15th in Belgrade, still the 14th in UTC.
        using var d = await OwnerDay.CreateAsync(fixture, "2030-01-14T23:30:00Z");

        await WashScenario.AssertErrorAsync(
            await d.PutCashAsync(Day, 1, 1, note: new string('a', 501)),
            HttpStatusCode.BadRequest, "Napomena može imati najviše 500 znakova.");
        await WashScenario.AssertErrorAsync(
            await d.PutCashAsync("15-01-2030", 1, 1),
            HttpStatusCode.BadRequest, "Unesite datum u formatu GGGG-MM-DD.");
        await WashScenario.AssertErrorAsync(
            await d.PutCashAsync("2030-01-16", 1, 1),
            HttpStatusCode.BadRequest, "Kasa ne može da se unese za budući datum.");
        Assert.Empty(await CountsAsync(d));

        await d.SaveCashAsync(Day, 1, 1);
    }

    [Fact]
    public async Task Parallel_saves_leave_one_row_and_an_audit_row_each()
    {
        using var d = await OwnerDay.CreateAsync(fixture);
        d.S.UseStaffToken();

        var responses = await Task.WhenAll(
            Enumerable.Range(1, 8).Select(i => d.PutCashAsync(Day, i, i * 10)));

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.Single(await CountsAsync(d));
        var audit = await d.S.AuditAsync();
        Assert.Equal(8, audit.Count);
        // Each save saw the one before it.
        Assert.Single(audit, a => a.OldValue is null);
    }

    [Fact]
    public async Task Each_tenant_has_its_own_count_of_a_day()
    {
        using var a = await OwnerDay.CreateAsync(fixture);
        using var b = await OwnerDay.CreateAsync(fixture);
        await b.SaveCashAsync(Day, 500, 600, note: "tudje");
        var before = await TenantSnapshot.TakeAsync(b.S);

        Assert.Equal(JsonValueKind.Null, (await a.ReportAsync(Day)).GetProperty("cash").ValueKind);
        await a.SaveCashAsync(Day, 1, 2);

        Assert.Equal(before, await TenantSnapshot.TakeAsync(b.S));
        Assert.Equal(1, Assert.Single(await CountsAsync(a)).OpeningCashRsd);
        Assert.Null(Assert.Single(await a.S.AuditAsync()).OldValue);
    }
}
