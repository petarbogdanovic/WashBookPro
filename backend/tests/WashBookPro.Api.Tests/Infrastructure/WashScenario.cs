using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Modules.Workers.Entities;
using Xunit;

namespace WashBookPro.Api.Tests.Infrastructure;

// One tenant with a bay, a 1000 RSD service, a worker and a tablet client that has
// already entered that worker's PIN.
public sealed class WashScenario : IDisposable
{
    public const string Pin = "4821";

    private readonly PostgresFixture _fixture;

    private WashScenario(PostgresFixture fixture) => _fixture = fixture;

    public TestData Data { get; private set; } = null!;
    public Tenant Tenant { get; private set; } = null!;
    public Bay Bay { get; private set; } = null!;
    public Service Service { get; private set; } = null!;
    public Guid WorkerId { get; private set; }
    public Guid UserId { get; private set; }
    public string StaffToken { get; private set; } = null!;
    public HttpClient Client { get; private set; } = null!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static async Task<WashScenario> CreateAsync(
        PostgresFixture fixture, WebApplicationFactory<Program>? factory = null, string role = "Worker")
    {
        var scenario = new WashScenario(fixture) { Data = new TestData(fixture) };
        var data = scenario.Data;
        scenario.Tenant = await data.CreateTenantAsync();
        scenario.Bay = await data.CreateBayAsync(scenario.Tenant.Id, "Boks 1");
        scenario.Service = await data.CreateServiceAsync(scenario.Tenant.Id, 30);
        scenario.WorkerId = await scenario.CreateWorkerAsync("Marko");

        var client = (factory ?? fixture.Factory).CreateClient();
        scenario.Client = client;
        var email = await data.CreateUserAsync(scenario.Tenant.Id, role);
        scenario.StaffToken = await data.LoginAsync(client, email);
        scenario.UserId = await scenario.QueryAsync(db =>
            db.Users.IgnoreQueryFilters().Where(u => u.Email == email).Select(u => u.Id).SingleAsync(Ct));
        await scenario.EnterPinAsync(scenario.WorkerId);
        return scenario;
    }

    public void Dispose() => Client.Dispose();

    public void UseStaffToken() => Authorize(StaffToken);

    private void Authorize(string token) =>
        Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);

    public async Task EnterPinAsync(Guid workerId)
    {
        UseStaffToken();
        var response = await Client.PostAsJsonAsync("/terminal/session", new { workerId, pin = Pin }, Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Authorize((await JsonAsync(response)).GetProperty("token").GetString()!);
    }

    public async Task<Guid> CreateWorkerAsync(string name)
    {
        var worker = new Worker
        {
            Id = Guid.NewGuid(),
            TenantId = Tenant.Id,
            Name = name,
            PinHash = BCrypt.Net.BCrypt.HashPassword(Pin),
            CreatedAt = DateTimeOffset.UtcNow,
        };
        await ExecuteAsync(db => db.Workers.Add(worker));
        return worker.Id;
    }

    public Task<Reservation> ReserveAsync(ReservationStatus status = ReservationStatus.Confirmed) =>
        Data.CreateReservationAsync(
            Tenant.Id, Bay.Id, Service.Id,
            new DateTime(2030, 1, 15, 9, 0, 0, DateTimeKind.Utc),
            new DateTime(2030, 1, 15, 9, 30, 0, DateTimeKind.Utc),
            status);

    // A wash can only be started from a reservation of the current Belgrade day.
    public async Task<Reservation> ReserveTodayAsync(ReservationStatus status = ReservationStatus.Confirmed)
    {
        var startsAt = await BelgradeTodayUtcAsync(10, 0);
        return await Data.CreateReservationAsync(
            Tenant.Id, Bay.Id, Service.Id, startsAt, startsAt.AddMinutes(30), status);
    }

    // Today's Belgrade date at that wall-clock time, as a UTC instant. In the last minute
    // of a day it first waits for the next one: the server reads the clock again in the
    // requests that follow, and "today" has to still be the same day there.
    public static async Task<DateTime> BelgradeTodayUtcAsync(int hour, int minute)
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById("Europe/Belgrade");
        DateTime BelgradeNow() => TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, zone);

        var untilMidnight = TimeSpan.FromDays(1) - BelgradeNow().TimeOfDay;
        if (untilMidnight < TimeSpan.FromMinutes(1))
            await Task.Delay(untilMidnight + TimeSpan.FromSeconds(1), Ct);

        var today = DateOnly.FromDateTime(BelgradeNow());
        return TimeZoneInfo.ConvertTimeToUtc(
            today.ToDateTime(new TimeOnly(hour, minute), DateTimeKind.Unspecified), zone);
    }

    public Dictionary<string, object?> StartBody(
        Guid? id = null, Guid? reservationId = null, string? plate = "NS123AB") => new()
    {
        ["id"] = id ?? Guid.NewGuid(),
        ["reservationId"] = reservationId,
        ["bayId"] = Bay.Id,
        ["serviceId"] = Service.Id,
        ["plateNumber"] = plate,
    };

    public Task<HttpResponseMessage> StartAsync(object body) => Client.PostAsJsonAsync("/washes", body, Ct);

    // Starts a walk-in (or reservation) wash that has to succeed and returns its id.
    public async Task<Guid> StartedAsync(Guid? reservationId = null)
    {
        var id = Guid.NewGuid();
        var response = await StartAsync(StartBody(id, reservationId));
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return id;
    }

    public Task<HttpResponseMessage> CompleteAsync(
        Guid id, int? paymentMethod = 0, decimal? priceRsd = 1000, string? priceReason = null) =>
        Client.PostAsJsonAsync($"/washes/{id}/complete", new { paymentMethod, priceRsd, priceReason }, Ct);

    public Task<HttpResponseMessage> AddExtraAsync(Guid washId, Guid serviceId, Guid? extraId = null) =>
        Client.PostAsJsonAsync($"/washes/{washId}/extras", new { id = extraId ?? Guid.NewGuid(), serviceId }, Ct);

    public async Task<List<JsonElement>> ListAsync(string date)
    {
        var response = await Client.GetAsync($"/washes?date={date}", Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await JsonAsync(response)).EnumerateArray().ToList();
    }

    public Task<List<Wash>> WashesAsync() => QueryAsync(db =>
        db.Washes.IgnoreQueryFilters().Where(w => w.TenantId == Tenant.Id).ToListAsync(Ct));

    public Task<List<AuditLog>> AuditAsync() => QueryAsync(db =>
        db.AuditLogs.IgnoreQueryFilters().Where(a => a.TenantId == Tenant.Id).OrderBy(a => a.At).ToListAsync(Ct));

    public async Task<ReservationStatus> StatusOfAsync(Reservation reservation) =>
        (await Data.GetReservationAsync(reservation.Id))!.Status;

    // No HTTP request in this scope, so reads need IgnoreQueryFilters.
    public async Task<T> QueryAsync<T>(Func<AppDbContext, Task<T>> query)
    {
        using var scope = _fixture.Factory.Services.CreateScope();
        return await query(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    public async Task ExecuteAsync(Action<AppDbContext> change)
    {
        using var scope = _fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        change(db);
        await db.SaveChangesAsync(Ct);
    }

    public static Task<JsonElement> JsonAsync(HttpResponseMessage response) =>
        response.Content.ReadFromJsonAsync<JsonElement>(Ct);

    public static async Task AssertErrorAsync(HttpResponseMessage response, HttpStatusCode status, string error)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal(error, (await JsonAsync(response)).GetProperty("error").GetString());
    }
}
