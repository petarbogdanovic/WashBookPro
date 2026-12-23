using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace WashBookPro.Api.Tests.Infrastructure;

// A tenant on a clock of its own, with the steps of the owner and the tablet that the
// report, cash and audit tests share.
public sealed class OwnerDay : IDisposable
{
    private readonly WebApplicationFactory<Program> _factory;

    private OwnerDay(MovableClock clock, WebApplicationFactory<Program> factory, WashScenario s)
    {
        Clock = clock;
        _factory = factory;
        S = s;
    }

    public MovableClock Clock { get; }
    public WashScenario S { get; }

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static async Task<OwnerDay> CreateAsync(PostgresFixture fixture, string now = "2030-01-15T09:00:00Z")
    {
        var clock = new MovableClock(now);
        var factory = clock.Factory(fixture);
        return new OwnerDay(clock, factory, await WashScenario.CreateAsync(fixture, factory, role: "Owner"));
    }

    public void Dispose()
    {
        S.Dispose();
        _factory.Dispose();
    }

    // Starts at `now` and charges right away, as the given worker.
    public async Task<Guid> WashAsync(string now, int paymentMethod = 0, decimal price = 1000, Guid? workerId = null)
    {
        var id = await StartAsync(now, workerId);
        await CompleteAsync(id, paymentMethod, price, price < 1000 ? "Popust" : null);
        return id;
    }

    public async Task<Guid> StartAsync(string now, Guid? workerId = null, Guid? reservationId = null)
    {
        Clock.Set(now);
        await S.EnterPinAsync(workerId ?? S.WorkerId);
        return await S.StartedAsync(reservationId);
    }

    // With the token and the clock as they are.
    public async Task CompleteAsync(Guid id, int paymentMethod = 0, decimal price = 1000, string? reason = null) =>
        await OkAsync(await S.CompleteAsync(id, paymentMethod, price, reason));

    public async Task CorrectAsync(string now, Guid id, int paymentMethod, decimal price, string reason)
    {
        Clock.Set(now);
        S.UseStaffToken();
        await OkAsync(await S.Client.PatchAsJsonAsync(
            $"/washes/{id}", new { paymentMethod, priceRsd = price, reason }, Ct));
    }

    public async Task VoidAsync(string now, Guid id, string reason)
    {
        Clock.Set(now);
        S.UseStaffToken();
        await OkAsync(await S.Client.PostAsJsonAsync($"/washes/{id}/void", new { reason }, Ct));
    }

    public async Task<Guid> ServiceAsync(string name, decimal price)
    {
        var service = await S.Data.CreateServiceAsync(S.Tenant.Id, 15);
        await S.ExecuteAsync(db =>
        {
            var row = db.Services.IgnoreQueryFilters().Single(x => x.Id == service.Id);
            row.Name = name;
            row.PriceRsd = price;
        });
        return service.Id;
    }

    public async Task<JsonElement> ReportAsync(string date)
    {
        S.UseStaffToken();
        return await GetAsync($"/reports/daily?date={date}");
    }

    public async Task<JsonElement> StatsAsync(string date)
    {
        S.UseStaffToken();
        return await GetAsync($"/reservations/stats?date={date}");
    }

    public async Task<JsonElement> AuditAsync(string date, bool important = false, string? before = null)
    {
        S.UseStaffToken();
        var query = before is null ? "" : $"&before={Uri.EscapeDataString(before)}";
        return await GetAsync($"/audit?date={date}&important={(important ? "true" : "false")}{query}");
    }

    public Task<HttpResponseMessage> PutCashAsync(
        string date, decimal? opening, decimal? counted, decimal? pos = null, string? note = null)
    {
        S.UseStaffToken();
        return S.Client.PutAsJsonAsync(
            $"/reports/daily/{date}/cash",
            new { openingCashRsd = opening, countedCashRsd = counted, posCardRsd = pos, note },
            Ct);
    }

    public async Task<JsonElement> SaveCashAsync(
        string date, decimal opening, decimal counted, decimal? pos = null, string? note = null)
    {
        var response = await PutCashAsync(date, opening, counted, pos, note);
        await OkAsync(response);
        return await WashScenario.JsonAsync(response);
    }

    private async Task<JsonElement> GetAsync(string url)
    {
        var response = await S.Client.GetAsync(url, Ct);
        await OkAsync(response);
        return await WashScenario.JsonAsync(response);
    }

    private static async Task OkAsync(HttpResponseMessage response) =>
        Assert.True(response.StatusCode == HttpStatusCode.OK,
            $"{(int)response.StatusCode} {await response.Content.ReadAsStringAsync(Ct)}");
}

public static class JsonShorthand
{
    public static decimal Money(this JsonElement json, string name) => json.GetProperty(name).GetDecimal();

    public static string? Text(this JsonElement json, string name) => json.GetProperty(name).GetString();

    public static List<JsonElement> Items(this JsonElement json, string name) =>
        json.GetProperty(name).EnumerateArray().ToList();

    public static string[] Fields(this JsonElement json) => json.EnumerateObject().Select(p => p.Name).ToArray();
}
