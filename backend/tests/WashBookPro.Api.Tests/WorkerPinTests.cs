using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Modules.Workers.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// Workers and the tablet PIN (ADR-032): management, terminal session, lockout and
// tenant isolation.
[Collection(ApiCollection.Name)]
public sealed class WorkerPinTests(PostgresFixture fixture)
{
    private const string Pin = "4821";
    private const string WrongPin = "0000";

    private readonly TestData _data = new(fixture);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class ManualTimeProvider : TimeProvider
    {
        private DateTimeOffset _now = DateTimeOffset.UtcNow;

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan by) => _now += by;
    }

    // ---- POST /terminal/session ----------------------------------------------------

    [Theory]
    [InlineData("Worker")]
    [InlineData("Owner")]
    public async Task Correct_pin_returns_a_short_worker_token(string signedInRole)
    {
        var tenant = await _data.CreateTenantAsync();
        using var client = fixture.Factory.CreateClient();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        await SignInAsync(client, tenant, signedInRole);
        var userId = ReadToken(client.DefaultRequestHeaders.Authorization!.Parameter!).Subject;

        var response = await StartSessionAsync(client, workerId, Pin);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await ReadJsonAsync(response);
        Assert.Equal(workerId, body.GetProperty("worker").GetProperty("id").GetGuid());
        Assert.Equal("Marko", body.GetProperty("worker").GetProperty("name").GetString());
        Assert.False(body.TryGetProperty("refreshToken", out _));

        var token = ReadToken(body.GetProperty("token").GetString()!);
        Assert.Equal(userId, token.Subject);
        Assert.Equal(tenant.Id.ToString(), Claim(token, "tenant_id"));
        Assert.Equal(workerId.ToString(), Claim(token, "worker_id"));
        Assert.Equal("Worker", Assert.Single(token.Claims, c => c.Type == ClaimTypes.Role).Value);
        var expiresAt = body.GetProperty("expiresAt").GetDateTimeOffset();
        Assert.InRange(expiresAt - DateTimeOffset.UtcNow, TimeSpan.FromMinutes(14), TimeSpan.FromMinutes(15));
        Assert.InRange(expiresAt.UtcDateTime - token.ValidTo, TimeSpan.Zero, TimeSpan.FromSeconds(1));

        // The token works on a Worker endpoint.
        Authorize(client, body.GetProperty("token").GetString()!);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/terminal/workers", Ct)).StatusCode);
    }

    [Fact]
    public async Task Fifth_wrong_pin_locks_for_five_minutes_and_then_counting_starts_again()
    {
        var clock = new ManualTimeProvider();
        using var factory = fixture.Factory.WithWebHostBuilder(b =>
            b.ConfigureTestServices(s => s.AddSingleton<TimeProvider>(clock)));
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");

        foreach (var expected in new[] { 4, 3, 2, 1 })
            await AssertWrongAsync(await StartSessionAsync(client, workerId, WrongPin), expected);

        await AssertLockedAsync(await StartSessionAsync(client, workerId, WrongPin), 300);

        clock.Advance(TimeSpan.FromMinutes(2));
        await AssertLockedAsync(await StartSessionAsync(client, workerId, Pin), 180);
        await AssertLockedAsync(await StartSessionAsync(client, workerId, WrongPin), 180);

        clock.Advance(TimeSpan.FromMinutes(3));
        await AssertWrongAsync(await StartSessionAsync(client, workerId, WrongPin), 4);
        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);
    }

    [Fact]
    public async Task Correct_pin_resets_the_counter()
    {
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");

        await AssertWrongAsync(await StartSessionAsync(client, workerId, WrongPin), 4);
        await AssertWrongAsync(await StartSessionAsync(client, workerId, WrongPin), 3);
        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);

        Assert.Equal(0, (await GetWorkerAsync(workerId)).FailedPinAttempts);
        await AssertWrongAsync(await StartSessionAsync(client, workerId, WrongPin), 4);
    }

    [Fact]
    public async Task Parallel_wrong_pins_are_each_counted_and_lock_the_worker()
    {
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");

        var responses = await Task.WhenAll(
            Enumerable.Range(0, 10).Select(_ => StartSessionAsync(client, workerId, WrongPin)));

        // Four 403, then the fifth counted attempt locks; the rest never get checked.
        Assert.Equal(4, responses.Count(r => r.StatusCode == HttpStatusCode.Forbidden));
        Assert.Equal(6, responses.Count(r => r.StatusCode == HttpStatusCode.TooManyRequests));
        var attemptsLeft = new List<int>();
        foreach (var response in responses.Where(r => r.StatusCode == HttpStatusCode.Forbidden))
            attemptsLeft.Add((await ReadJsonAsync(response)).GetProperty("attemptsLeft").GetInt32());
        Assert.Equal([1, 2, 3, 4], attemptsLeft.Order());

        var stored = await GetWorkerAsync(workerId);
        Assert.Equal(5, stored.FailedPinAttempts);
        Assert.NotNull(stored.LockedUntil);
    }

    [Fact]
    public async Task Unknown_inactive_and_other_tenants_worker_get_the_same_404()
    {
        var a = await _data.CreateTenantAsync();
        var b = await _data.CreateTenantAsync();
        var inactive = await CreateWorkerAsync(a, "Neaktivan", isActive: false);
        var foreign = await CreateWorkerAsync(b, "Tudji");
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, a, "Worker");

        var bodies = new List<string>();
        foreach (var id in new[] { Guid.NewGuid(), inactive, foreign })
        foreach (var pin in new[] { Pin, WrongPin })
        {
            var response = await StartSessionAsync(client, id, pin);
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            bodies.Add(await response.Content.ReadAsStringAsync(Ct));
        }

        Assert.Single(bodies.Distinct());
        Assert.Equal(0, (await GetWorkerAsync(foreign)).FailedPinAttempts);
        Assert.Equal(0, (await GetWorkerAsync(inactive)).FailedPinAttempts);
    }

    [Fact]
    public async Task Terminal_list_has_only_own_active_workers_by_name()
    {
        var a = await _data.CreateTenantAsync();
        var b = await _data.CreateTenantAsync();
        var zoran = await CreateWorkerAsync(a, "Zoran");
        var ana = await CreateWorkerAsync(a, "Ana");
        await CreateWorkerAsync(a, "Bivsi", isActive: false);
        await CreateWorkerAsync(b, "Tudji");
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, a, "Worker");

        var body = await ReadJsonAsync(await client.GetAsync("/terminal/workers", Ct));

        Assert.Equal([ana, zoran], body.EnumerateArray().Select(w => w.GetProperty("id").GetGuid()));
        Assert.All(body.EnumerateArray(), w =>
            Assert.Equal(["id", "name"], w.EnumerateObject().Select(p => p.Name)));
    }

    [Theory]
    [InlineData("123")]
    [InlineData("12345")]
    [InlineData("12a4")]
    [InlineData("١٢٣٤")]
    [InlineData(" 123")]
    [InlineData(null)]
    public async Task Invalid_pin_format_returns_400_everywhere_and_is_not_counted(string? pin)
    {
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, tenant, "Owner");

        var create = await client.PostAsJsonAsync("/workers", new { name = "Novi", pin }, Ct);
        var change = await client.PutAsJsonAsync($"/workers/{workerId}/pin", new { pin }, Ct);
        var session = await StartSessionAsync(client, workerId, pin);

        Assert.Equal(HttpStatusCode.BadRequest, create.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, change.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, session.StatusCode);
        Assert.Equal(0, (await GetWorkerAsync(workerId)).FailedPinAttempts);
        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);
    }

    // ---- /workers ------------------------------------------------------------------

    [Fact]
    public async Task Owner_endpoints_reject_worker_token_terminal_token_and_anonymous()
    {
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = fixture.Factory.CreateClient();

        await AssertOwnerEndpointsAsync(client, workerId, HttpStatusCode.Unauthorized);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/terminal/workers", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await StartSessionAsync(client, workerId, Pin)).StatusCode);

        await SignInAsync(client, tenant, "Worker");
        await AssertOwnerEndpointsAsync(client, workerId, HttpStatusCode.Forbidden);

        // Terminal token obtained on a tablet where the owner is signed in.
        await SignInAsync(client, tenant, "Owner");
        var session = await ReadJsonAsync(await StartSessionAsync(client, workerId, Pin));
        Authorize(client, session.GetProperty("token").GetString()!);
        await AssertOwnerEndpointsAsync(client, workerId, HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task Owner_cannot_see_or_change_another_tenants_worker()
    {
        var a = await _data.CreateTenantAsync();
        var b = await _data.CreateTenantAsync();
        var foreign = await CreateWorkerAsync(b, "Tudji");
        var before = await GetWorkerAsync(foreign);
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, a, "Owner");

        var list = await ReadJsonAsync(await client.GetAsync("/workers", Ct));
        var rename = await client.PatchAsJsonAsync($"/workers/{foreign}", new { name = "Preuzet" }, Ct);
        var deactivate = await client.PatchAsJsonAsync($"/workers/{foreign}", new { isActive = false }, Ct);
        var changePin = await client.PutAsJsonAsync($"/workers/{foreign}/pin", new { pin = "9999" }, Ct);

        Assert.Empty(list.EnumerateArray());
        Assert.Equal(HttpStatusCode.NotFound, rename.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, deactivate.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, changePin.StatusCode);
        var after = await GetWorkerAsync(foreign);
        Assert.Equal((before.Name, before.IsActive, before.PinHash), (after.Name, after.IsActive, after.PinHash));
    }

    [Fact]
    public async Task Create_list_rename_and_deactivate_never_expose_the_pin()
    {
        var tenant = await _data.CreateTenantAsync();
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, tenant, "Owner");

        var created = await client.PostAsJsonAsync("/workers", new { name = "  Zoran  ", pin = Pin }, Ct);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var id = (await ReadJsonAsync(created)).GetProperty("id").GetGuid();
        var other = await client.PostAsJsonAsync("/workers", new { name = "Ana", pin = Pin }, Ct);
        var deactivated = await client.PatchAsJsonAsync($"/workers/{id}", new { isActive = false }, Ct);
        var renamed = await client.PatchAsJsonAsync($"/workers/{id}", new { name = " Boris " }, Ct);
        var third = await client.PostAsJsonAsync("/workers", new { name = "Vlada", pin = Pin }, Ct);
        var list = await client.GetAsync("/workers", Ct);
        var terminal = await client.GetAsync("/terminal/workers", Ct);
        var thirdId = JsonDocument.Parse(await list.Content.ReadAsStringAsync(Ct)).RootElement.EnumerateArray()
            .Single(w => w.GetProperty("name").GetString() == "Vlada").GetProperty("id").GetGuid();
        var session = await StartSessionAsync(client, thirdId, Pin);

        var items = JsonDocument.Parse(await list.Content.ReadAsStringAsync(Ct)).RootElement.EnumerateArray().ToList();
        Assert.Equal(["Ana", "Vlada", "Boris"], items.Select(w => w.GetProperty("name").GetString()));
        Assert.Equal([true, true, false], items.Select(w => w.GetProperty("isActive").GetBoolean()));
        Assert.All(items, w =>
            Assert.Equal(["id", "name", "isActive", "isLocked"], w.EnumerateObject().Select(p => p.Name)));

        var hash = (await GetWorkerAsync(id)).PinHash;
        Assert.NotEqual(Pin, hash);
        foreach (var response in new[] { created, other, deactivated, renamed, third, list, terminal })
        {
            Assert.True(response.IsSuccessStatusCode);
            AssertNoPinOrHash(await response.Content.ReadAsStringAsync(Ct));
        }

        // The session response carries a JWT, whose random signature can spell "pin":
        // check its exact shape and claims, and search the text without the token.
        Assert.True(session.IsSuccessStatusCode);
        var sessionText = await session.Content.ReadAsStringAsync(Ct);
        var body = JsonDocument.Parse(sessionText).RootElement;
        Assert.Equal(["token", "expiresAt", "worker"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(["id", "name"], body.GetProperty("worker").EnumerateObject().Select(p => p.Name));
        var token = body.GetProperty("token").GetString()!;
        Assert.Equal(
            new[] { "sub", "tenant_id", ClaimTypes.Role, "worker_id", "exp", "iss", "aud" }.Order(),
            ReadToken(token).Claims.Select(c => c.Type).Order());
        AssertNoPinOrHash(sessionText.Replace(token, ""));
    }

    private static void AssertNoPinOrHash(string text)
    {
        Assert.DoesNotContain("pin", text, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("$2", text);
        Assert.DoesNotContain($"\"{Pin}\"", text);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData(null)]
    [InlineData("1234567890123456789012345678901234567890123456789012345678901")]
    public async Task Blank_or_too_long_name_returns_400(string? name)
    {
        var tenant = await _data.CreateTenantAsync();
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, tenant, "Owner");

        var response = await client.PostAsJsonAsync("/workers", new { name, pin = Pin }, Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Duplicate_active_name_returns_409_on_create_rename_and_reactivate()
    {
        var tenant = await _data.CreateTenantAsync();
        var otherTenant = await _data.CreateTenantAsync();
        await CreateWorkerAsync(otherTenant, "Petar");
        var marko = await CreateWorkerAsync(tenant, "Marko");
        var old = await CreateWorkerAsync(tenant, "MARKO", isActive: false);
        var jovana = await CreateWorkerAsync(tenant, "Jovana");
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, tenant, "Owner");

        var create = await client.PostAsJsonAsync("/workers", new { name = " marko ", pin = Pin }, Ct);
        var rename = await client.PatchAsJsonAsync($"/workers/{jovana}", new { name = "mArKo" }, Ct);
        var reactivate = await client.PatchAsJsonAsync($"/workers/{old}", new { isActive = true }, Ct);
        var ownName = await client.PatchAsJsonAsync($"/workers/{marko}", new { name = "MARKO" }, Ct);
        var usedElsewhere = await client.PostAsJsonAsync("/workers", new { name = "Petar", pin = Pin }, Ct);

        Assert.Equal(HttpStatusCode.Conflict, create.StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, rename.StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, reactivate.StatusCode);
        Assert.Equal(HttpStatusCode.OK, ownName.StatusCode);
        Assert.Equal(HttpStatusCode.Created, usedElsewhere.StatusCode);
        Assert.Equal("Jovana", (await GetWorkerAsync(jovana)).Name);
        Assert.False((await GetWorkerAsync(old)).IsActive);
    }

    [Fact]
    public async Task Parallel_creates_with_the_same_name_make_one_worker()
    {
        var tenant = await _data.CreateTenantAsync();
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, tenant, "Owner");

        var responses = await Task.WhenAll(Enumerable.Range(0, 5)
            .Select(_ => client.PostAsJsonAsync("/workers", new { name = "Marko", pin = Pin }, Ct)));

        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.Created);
        Assert.Equal(4, responses.Count(r => r.StatusCode == HttpStatusCode.Conflict));
    }

    [Fact]
    public async Task Changing_the_pin_unlocks_and_the_old_pin_stops_working()
    {
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, tenant, "Owner");

        for (var i = 0; i < 5; i++)
            await StartSessionAsync(client, workerId, WrongPin);
        var locked = await ReadJsonAsync(await client.GetAsync("/workers", Ct));
        Assert.True(locked[0].GetProperty("isLocked").GetBoolean());

        var change = await client.PutAsJsonAsync($"/workers/{workerId}/pin", new { pin = "7350" }, Ct);

        Assert.Equal(HttpStatusCode.NoContent, change.StatusCode);
        var unlocked = await ReadJsonAsync(await client.GetAsync("/workers", Ct));
        Assert.False(unlocked[0].GetProperty("isLocked").GetBoolean());
        await AssertWrongAsync(await StartSessionAsync(client, workerId, Pin), 4);
        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, "7350")).StatusCode);
    }

    // A lockout written by a parallel /terminal/session while the owner changes the
    // PIN. The test holds the worker row lock the way the session does, waits until
    // the PIN change is blocked on it, then locks the worker out and commits.
    [Fact]
    public async Task Pin_change_clears_a_lockout_committed_while_it_was_waiting()
    {
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = fixture.Factory.CreateClient();
        await SignInAsync(client, tenant, "Owner");

        using var scope = fixture.Factory.Services.CreateScope();
        var connectionString = scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.GetConnectionString();
        await using var holder = new NpgsqlConnection(connectionString);
        await using var observer = new NpgsqlConnection(connectionString);
        await holder.OpenAsync(Ct);
        await observer.OpenAsync(Ct);
        await using var transaction = await holder.BeginTransactionAsync(Ct);
        await ExecuteAsync(holder, """SELECT 1 FROM "Workers" WHERE "Id" = $1 FOR UPDATE""", workerId);

        var change = client.PutAsJsonAsync($"/workers/{workerId}/pin", new { pin = "7350" }, Ct);
        await WaitUntilBlockedByAsync(observer, holder.ProcessID, change);

        await ExecuteAsync(holder,
            """UPDATE "Workers" SET "FailedPinAttempts" = 5, "LockedUntil" = now() + interval '5 minutes' WHERE "Id" = $1""",
            workerId);
        await transaction.CommitAsync(Ct);

        Assert.Equal(HttpStatusCode.NoContent, (await change).StatusCode);
        var stored = await GetWorkerAsync(workerId);
        Assert.Equal(0, stored.FailedPinAttempts);
        Assert.Null(stored.LockedUntil);
        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, "7350")).StatusCode);
    }

    // ---- lockouts in a row ---------------------------------------------------------

    [Fact]
    public async Task Each_lockout_in_a_row_lasts_longer_up_to_an_hour()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");

        var ends = new List<DateTimeOffset>();
        foreach (var seconds in new[] { 300, 900, 3600, 3600 })
        {
            // A lockout that is over gives all five attempts again.
            await LockAsync(client, workerId, seconds);
            var stored = await GetWorkerAsync(workerId);
            Assert.Equal(ends.Count + 1, stored.LockoutCount);
            ends.Add(stored.LockedUntil!.Value);

            clock.Advance(TimeSpan.FromSeconds(seconds - 1));
            await AssertLockedAsync(await StartSessionAsync(client, workerId, Pin), 1);
            clock.Advance(TimeSpan.FromSeconds(1));
        }

        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var rows = await db.AuditLogs.IgnoreQueryFilters()
            .Where(a => a.EntityId == workerId)
            .OrderBy(a => a.At)
            .ToListAsync(Ct);
        Assert.All(rows, row =>
        {
            Assert.Equal(("worker.locked", tenant.Id), (row.Action, row.TenantId));
            Assert.Null(row.ActorWorkerId);
            Assert.Null(row.OldValue);
        });
        Assert.Equal(ends, rows.Select(row =>
            JsonDocument.Parse(row.NewValue!).RootElement.GetProperty("lockedUntil").GetDateTimeOffset()));
    }

    [Fact]
    public async Task Correct_pin_forgets_the_lockouts_only_a_day_after_the_last_one_ended()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");
        await LockAsync(client, workerId, 300);

        clock.Advance(TimeSpan.FromMinutes(5) + TimeSpan.FromHours(1));
        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);
        Assert.Equal(1, (await GetWorkerAsync(workerId)).LockoutCount);
        await LockAsync(client, workerId, 900);

        clock.Advance(TimeSpan.FromMinutes(15) + TimeSpan.FromHours(24) - TimeSpan.FromSeconds(1));
        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);
        Assert.Equal(2, (await GetWorkerAsync(workerId)).LockoutCount);

        clock.Advance(TimeSpan.FromSeconds(1));
        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);
        Assert.Equal(0, (await GetWorkerAsync(workerId)).LockoutCount);
        await LockAsync(client, workerId, 300);
    }

    [Fact]
    public async Task Time_alone_does_not_forget_the_lockouts()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");
        await LockAsync(client, workerId, 300);

        clock.Advance(TimeSpan.FromDays(3));

        await LockAsync(client, workerId, 900);
    }

    [Fact]
    public async Task A_new_pin_forgets_the_lockouts()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Owner");
        await LockAsync(client, workerId, 300);
        clock.Advance(TimeSpan.FromMinutes(5));
        await LockAsync(client, workerId, 900);

        var change = await client.PutAsJsonAsync($"/workers/{workerId}/pin", new { pin = "7350" }, Ct);

        Assert.Equal(HttpStatusCode.NoContent, change.StatusCode);
        var stored = await GetWorkerAsync(workerId);
        Assert.Equal((0, 0), (stored.LockoutCount, stored.FailedPinAttempts));
        Assert.Null(stored.LockedUntil);
        await LockAsync(client, workerId, 300);
    }

    [Fact]
    public async Task Deactivating_and_reactivating_keeps_the_lockout()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Owner");
        await LockAsync(client, workerId, 300);

        await client.PatchAsJsonAsync($"/workers/{workerId}", new { isActive = false }, Ct);
        var reactivated = await ReadJsonAsync(
            await client.PatchAsJsonAsync($"/workers/{workerId}", new { isActive = true }, Ct));

        Assert.True(reactivated.GetProperty("isLocked").GetBoolean());
        await AssertLockedAsync(await StartSessionAsync(client, workerId, Pin), 300);
        clock.Advance(TimeSpan.FromMinutes(5));
        var list = await ReadJsonAsync(await client.GetAsync("/workers", Ct));
        Assert.False(list[0].GetProperty("isLocked").GetBoolean());
        await LockAsync(client, workerId, 900);
    }

    [Fact]
    public async Task Parallel_wrong_pins_raise_the_lockout_count_once()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");
        await LockAsync(client, workerId, 300);
        clock.Advance(TimeSpan.FromMinutes(5));

        var responses = await Task.WhenAll(
            Enumerable.Range(0, 10).Select(_ => StartSessionAsync(client, workerId, WrongPin)));

        Assert.Equal(4, responses.Count(r => r.StatusCode == HttpStatusCode.Forbidden));
        foreach (var response in responses.Where(r => r.StatusCode != HttpStatusCode.Forbidden))
            await AssertLockedAsync(response, 900);
        Assert.Equal(2, (await GetWorkerAsync(workerId)).LockoutCount);
    }

    [Fact]
    public async Task Lockouts_of_one_worker_do_not_affect_others()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var a = await _data.CreateTenantAsync();
        var b = await _data.CreateTenantAsync();
        var locked = await CreateWorkerAsync(a, "Marko");
        var colleague = await CreateWorkerAsync(a, "Ana");
        var foreign = await CreateWorkerAsync(b, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, a, "Worker");
        await LockAsync(client, locked, 300);
        clock.Advance(TimeSpan.FromMinutes(5));
        await LockAsync(client, locked, 900);

        foreach (var id in new[] { colleague, foreign })
        {
            var stored = await GetWorkerAsync(id);
            Assert.Equal((0, 0), (stored.LockoutCount, stored.FailedPinAttempts));
            Assert.Null(stored.LockedUntil);
        }

        await LockAsync(client, colleague, 300);
        await SignInAsync(client, b, "Worker");
        await LockAsync(client, foreign, 300);
    }

    // ---- wrong PINs in total -------------------------------------------------------

    [Fact]
    public async Task The_fifteenth_wrong_pin_locks_even_with_correct_ones_between()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");

        await MistakesAsync(client, workerId, 12);
        // What is left in total is now less than what is left in a row.
        await AssertWrongAsync(await StartSessionAsync(client, workerId, WrongPin), 2);
        await AssertWrongAsync(await StartSessionAsync(client, workerId, WrongPin), 1);
        await AssertLockedAsync(await StartSessionAsync(client, workerId, WrongPin), 300);
        await AssertLockedAsync(await StartSessionAsync(client, workerId, Pin), 300);

        var stored = await GetWorkerAsync(workerId);
        Assert.Equal((0, 0, 1), (stored.TotalFailedPinAttempts, stored.FailedPinAttempts, stored.LockoutCount));

        // The next lockout by the total lasts longer, and each writes its count.
        clock.Advance(TimeSpan.FromMinutes(5));
        await MistakesAsync(client, workerId, 14);
        await AssertLockedAsync(await StartSessionAsync(client, workerId, WrongPin), 900);

        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var rows = await db.AuditLogs.IgnoreQueryFilters()
            .Where(a => a.EntityId == workerId)
            .OrderBy(a => a.At)
            .ToListAsync(Ct);
        Assert.All(rows, row => Assert.Equal(("worker.locked", tenant.Id), (row.Action, row.TenantId)));
        Assert.Equal([1, 2], rows.Select(row =>
            JsonDocument.Parse(row.NewValue!).RootElement.GetProperty("lockoutCount").GetInt32()));
    }

    [Fact]
    public async Task Fourteen_wrong_pins_with_correct_ones_between_do_not_lock()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");

        await MistakesAsync(client, workerId, 14);

        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);
        var stored = await GetWorkerAsync(workerId);
        Assert.Equal((14, 0, 0), (stored.TotalFailedPinAttempts, stored.FailedPinAttempts, stored.LockoutCount));
        Assert.Null(stored.LockedUntil);
    }

    // The day is counted from the last wrong PIN, not from the correct ones after it.
    [Theory]
    [InlineData(24 * 3600 - 1, 14)]
    [InlineData(24 * 3600, 0)]
    public async Task Correct_pin_forgets_the_total_a_day_after_the_last_wrong_one(int seconds, int total)
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");
        await MistakesAsync(client, workerId, 14);

        clock.Advance(TimeSpan.FromHours(12));
        await SignInAsync(client, tenant, "Worker");
        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);
        clock.Advance(TimeSpan.FromSeconds(seconds) - TimeSpan.FromHours(12));
        await SignInAsync(client, tenant, "Worker");
        Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);

        Assert.Equal(total, (await GetWorkerAsync(workerId)).TotalFailedPinAttempts);
    }

    [Fact]
    public async Task An_occasional_mistake_with_a_quiet_day_after_it_never_adds_up()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");

        for (var day = 0; day < 20; day++)
        {
            await MistakesAsync(client, workerId, 1);
            clock.Advance(TimeSpan.FromHours(25));
            await SignInAsync(client, tenant, "Worker");
            Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);
            Assert.Equal(0, (await GetWorkerAsync(workerId)).TotalFailedPinAttempts);
        }
    }

    [Fact]
    public async Task A_new_pin_forgets_the_total()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Owner");
        await MistakesAsync(client, workerId, 14);

        var change = await client.PutAsJsonAsync($"/workers/{workerId}/pin", new { pin = "7350" }, Ct);

        Assert.Equal(HttpStatusCode.NoContent, change.StatusCode);
        var stored = await GetWorkerAsync(workerId);
        Assert.Equal(0, stored.TotalFailedPinAttempts);
        Assert.Null(stored.LastFailedPinAt);
        await AssertWrongAsync(await StartSessionAsync(client, workerId, WrongPin), 4);
    }

    [Fact]
    public async Task A_lockout_by_five_in_a_row_forgets_the_total()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");
        await MistakesAsync(client, workerId, 8);

        await LockAsync(client, workerId, 300);

        Assert.Equal(0, (await GetWorkerAsync(workerId)).TotalFailedPinAttempts);
    }

    [Fact]
    public async Task Parallel_wrong_pins_at_the_fifteenth_lock_once()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var tenant = await _data.CreateTenantAsync();
        var workerId = await CreateWorkerAsync(tenant, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, tenant, "Worker");
        await MistakesAsync(client, workerId, 14);

        var responses = await Task.WhenAll(
            Enumerable.Range(0, 10).Select(_ => StartSessionAsync(client, workerId, WrongPin)));

        foreach (var response in responses)
            await AssertLockedAsync(response, 300);
        var stored = await GetWorkerAsync(workerId);
        Assert.Equal((0, 1), (stored.TotalFailedPinAttempts, stored.LockoutCount));
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.Equal(1, await db.AuditLogs.IgnoreQueryFilters().CountAsync(a => a.EntityId == workerId, Ct));
    }

    [Fact]
    public async Task The_total_of_one_worker_does_not_affect_others()
    {
        var clock = new ManualTimeProvider();
        using var factory = LockoutFactory(clock);
        var a = await _data.CreateTenantAsync();
        var b = await _data.CreateTenantAsync();
        var guessed = await CreateWorkerAsync(a, "Marko");
        var colleague = await CreateWorkerAsync(a, "Ana");
        var foreign = await CreateWorkerAsync(b, "Marko");
        using var client = factory.CreateClient();
        await SignInAsync(client, a, "Worker");

        await MistakesAsync(client, guessed, 14);
        await AssertLockedAsync(await StartSessionAsync(client, guessed, WrongPin), 300);

        foreach (var id in new[] { colleague, foreign })
        {
            var stored = await GetWorkerAsync(id);
            Assert.Equal((0, 0), (stored.TotalFailedPinAttempts, stored.FailedPinAttempts));
            Assert.Null(stored.LastFailedPinAt);
            Assert.Null(stored.LockedUntil);
        }

        await AssertWrongAsync(await StartSessionAsync(client, colleague, WrongPin), 4);
        await SignInAsync(client, b, "Worker");
        await AssertWrongAsync(await StartSessionAsync(client, foreign, WrongPin), 4);
    }

    // ---- helpers -------------------------------------------------------------------

    // Wrong PINs that never make five in a row: a correct one follows every four.
    private static async Task MistakesAsync(HttpClient client, Guid workerId, int count)
    {
        for (var i = 1; i <= count; i++)
        {
            Assert.Equal(HttpStatusCode.Forbidden, (await StartSessionAsync(client, workerId, WrongPin)).StatusCode);
            if (i % 4 == 0)
                Assert.Equal(HttpStatusCode.OK, (await StartSessionAsync(client, workerId, Pin)).StatusCode);
        }
    }

    // These tests send more attempts than the terminal rate limit allows in a minute.
    private WebApplicationFactory<Program> LockoutFactory(TimeProvider clock) =>
        fixture.Factory.WithWebHostBuilder(b =>
        {
            b.UseSetting("RateLimiting:TerminalSession:PermitLimit", "100000");
            b.ConfigureTestServices(s => s.AddSingleton(clock));
        });

    // Five wrong PINs from a clean count; the fifth locks for the given time.
    private static async Task LockAsync(HttpClient client, Guid workerId, int seconds)
    {
        foreach (var expected in new[] { 4, 3, 2, 1 })
            await AssertWrongAsync(await StartSessionAsync(client, workerId, WrongPin), expected);
        await AssertLockedAsync(await StartSessionAsync(client, workerId, WrongPin), seconds);
    }

    private static async Task ExecuteAsync(NpgsqlConnection connection, string sql, Guid workerId)
    {
        await using var command = new NpgsqlCommand(sql, connection) { Parameters = { new() { Value = workerId } } };
        await command.ExecuteNonQueryAsync(Ct);
    }

    private static async Task WaitUntilBlockedByAsync(NpgsqlConnection observer, int holderPid, Task request)
    {
        await using var command = new NpgsqlCommand(
            "SELECT count(*) FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", observer)
        {
            Parameters = { new() { Value = holderPid } },
        };

        var deadline = DateTime.UtcNow.AddSeconds(30);
        while ((long)(await command.ExecuteScalarAsync(Ct))! == 0)
        {
            Assert.False(request.IsCompleted, "The request finished without waiting for the row lock.");
            Assert.True(DateTime.UtcNow < deadline, "The request never blocked on the row lock.");
            await Task.Delay(20, Ct);
        }
    }

    private async Task<Guid> CreateWorkerAsync(Tenant tenant, string name, bool isActive = true)
    {
        var worker = new Worker
        {
            Id = Guid.NewGuid(),
            TenantId = tenant.Id,
            Name = name,
            PinHash = BCrypt.Net.BCrypt.HashPassword(Pin),
            IsActive = isActive,
            CreatedAt = DateTimeOffset.UtcNow,
        };

        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        db.Workers.Add(worker);
        await db.SaveChangesAsync();
        return worker.Id;
    }

    private async Task<Worker> GetWorkerAsync(Guid id)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Workers.IgnoreQueryFilters().SingleAsync(w => w.Id == id);
    }

    private async Task SignInAsync(HttpClient client, Tenant tenant, string role)
    {
        client.DefaultRequestHeaders.Authorization = null;
        var email = await _data.CreateUserAsync(tenant.Id, role);
        Authorize(client, await _data.LoginAsync(client, email));
    }

    private static void Authorize(HttpClient client, string token) =>
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);

    private static Task<HttpResponseMessage> StartSessionAsync(HttpClient client, Guid workerId, string? pin) =>
        client.PostAsJsonAsync("/terminal/session", new { workerId, pin }, Ct);

    private static async Task AssertOwnerEndpointsAsync(HttpClient client, Guid workerId, HttpStatusCode expected)
    {
        var responses = new[]
        {
            await client.GetAsync("/workers", Ct),
            await client.PostAsJsonAsync("/workers", new { name = "Novi", pin = Pin }, Ct),
            await client.PatchAsJsonAsync($"/workers/{workerId}", new { isActive = false }, Ct),
            await client.PutAsJsonAsync($"/workers/{workerId}/pin", new { pin = "9999" }, Ct),
        };

        Assert.All(responses, r => Assert.Equal(expected, r.StatusCode));
    }

    private static async Task AssertWrongAsync(HttpResponseMessage response, int attemptsLeft)
    {
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        var body = await ReadJsonAsync(response);
        Assert.Equal(attemptsLeft, body.GetProperty("attemptsLeft").GetInt32());
        Assert.False(string.IsNullOrEmpty(body.GetProperty("error").GetString()));
    }

    private static async Task AssertLockedAsync(HttpResponseMessage response, int retryAfterSeconds)
    {
        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
        var body = await ReadJsonAsync(response);
        Assert.Equal(retryAfterSeconds, body.GetProperty("retryAfterSeconds").GetInt32());
        Assert.True(body.GetProperty("locked").GetBoolean());
        Assert.False(string.IsNullOrEmpty(body.GetProperty("error").GetString()));
    }

    private static Task<JsonElement> ReadJsonAsync(HttpResponseMessage response) =>
        response.Content.ReadFromJsonAsync<JsonElement>(Ct);

    private static JwtSecurityToken ReadToken(string token) => new JwtSecurityTokenHandler().ReadJwtToken(token);

    private static string Claim(JwtSecurityToken token, string type) =>
        Assert.Single(token.Claims, c => c.Type == type).Value;
}
