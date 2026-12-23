using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using WashBookPro.Api.Common.Email;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Customers;
using WashBookPro.Api.Modules.Tenants;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;
using static WashBookPro.Api.Tests.Infrastructure.WashScenario;

namespace WashBookPro.Api.Tests;

// Fixes from the sprint A2 security review: lockout audit, lastCorrection, logout,
// input limits, logs without personal data and the terminal rate limit.
[Collection(ApiCollection.Name)]
public sealed class SecurityAuditTests(PostgresFixture fixture)
{
    private const string WrongPin = "0000";

    private readonly TestData _data = new(fixture);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    // ---- lockout ----------------------------------------------------------------------

    [Fact]
    public async Task A_lockout_writes_one_row_with_the_account_as_actor()
    {
        using var s = await CreateAsync(fixture);
        var victim = await s.CreateWorkerAsync("Ana");

        // The client holds Marko's terminal token: he is not the one to blame.
        for (var i = 0; i < 4; i++) await PinAsync(s.Client, victim, WrongPin);
        Assert.Empty(await s.AuditAsync());

        Assert.Equal(HttpStatusCode.TooManyRequests, (await PinAsync(s.Client, victim, WrongPin)).StatusCode);
        await PinAsync(s.Client, victim, WrongPin);
        await PinAsync(s.Client, victim, Pin);

        var row = Assert.Single(await s.AuditAsync());
        Assert.Equal("Worker", row.EntityType);
        Assert.Equal(victim, row.EntityId);
        Assert.Equal("worker.locked", row.Action);
        Assert.Equal(s.UserId, row.ActorUserId);
        Assert.Null(row.ActorWorkerId);
        Assert.Null(row.OldValue);
        Assert.Null(row.Reason);
        var value = JsonDocument.Parse(row.NewValue!).RootElement;
        Assert.Equal(["lockedUntil", "lockoutCount"], value.EnumerateObject().Select(p => p.Name));
        Assert.Equal(1, value.GetProperty("lockoutCount").GetInt32());
        var stored = await s.QueryAsync(db =>
            db.Workers.IgnoreQueryFilters().SingleAsync(w => w.Id == victim, Ct));
        Assert.Equal(stored.LockedUntil, value.GetProperty("lockedUntil").GetDateTimeOffset());
    }

    [Fact]
    public async Task Parallel_wrong_pins_write_one_lockout_row()
    {
        using var s = await CreateAsync(fixture);
        s.UseStaffToken();

        await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => PinAsync(s.Client, s.WorkerId, WrongPin)));

        Assert.Equal("worker.locked", Assert.Single(await s.AuditAsync()).Action);
    }

    // ---- lastCorrection ---------------------------------------------------------------

    [Fact]
    public async Task Washes_show_who_corrected_them_last()
    {
        using var s = await CreateAsync(fixture, role: "Owner");
        var other = await s.CreateWorkerAsync("Ana");
        var id = Guid.NewGuid();

        var started = await JsonAsync(await s.StartAsync(s.StartBody(id)));
        Assert.Equal(JsonValueKind.Null, started.GetProperty("lastCorrection").ValueKind);
        var completed = await JsonAsync(await s.CompleteAsync(id));
        Assert.Equal(JsonValueKind.Null, completed.GetProperty("lastCorrection").ValueKind);

        await s.EnterPinAsync(other);
        var byWorker = (await JsonAsync(await CorrectAsync(s, id, 900))).GetProperty("lastCorrection");
        Assert.Equal(other, byWorker.GetProperty("by").GetProperty("id").GetGuid());
        Assert.Equal("Ana", byWorker.GetProperty("by").GetProperty("name").GetString());
        Assert.EndsWith("Z", byWorker.GetProperty("at").GetString());

        s.UseStaffToken();
        var byOwner = (await JsonAsync(await CorrectAsync(s, id, 800))).GetProperty("lastCorrection");
        Assert.Equal(JsonValueKind.Null, byOwner.GetProperty("by").ValueKind);
        var rows = (await s.AuditAsync()).Where(r => r.Action == "wash.corrected").ToList();
        Assert.Equal(2, rows.Count);
        Assert.Equal(rows[1].At, byOwner.GetProperty("at").GetDateTime());

        await s.EnterPinAsync(s.WorkerId);
        await CorrectAsync(s, id, 700);
        var untouched = await s.StartedAsync();

        var listed = await s.ListAsync(Today());
        var corrected = listed.Single(w => w.GetProperty("id").GetGuid() == id).GetProperty("lastCorrection");
        Assert.Equal("Marko", corrected.GetProperty("by").GetProperty("name").GetString());
        Assert.Equal(
            JsonValueKind.Null,
            listed.Single(w => w.GetProperty("id").GetGuid() == untouched).GetProperty("lastCorrection").ValueKind);
    }

    [Fact]
    public async Task Another_tenants_audit_row_is_never_a_last_correction()
    {
        using var a = await CreateAsync(fixture);
        using var b = await CreateAsync(fixture);
        var id = await a.StartedAsync();
        await b.ExecuteAsync(db => db.AuditLogs.Add(new AuditLog
        {
            Id = Guid.NewGuid(),
            TenantId = b.Tenant.Id,
            EntityType = "Wash",
            EntityId = id,
            Action = "wash.corrected",
            ActorWorkerId = b.WorkerId,
            At = DateTime.UtcNow,
        }));

        var listed = Assert.Single(await a.ListAsync(Today()));

        Assert.Equal(JsonValueKind.Null, listed.GetProperty("lastCorrection").ValueKind);
    }

    // ---- logout -------------------------------------------------------------------------

    [Fact]
    public async Task Logout_revokes_the_refresh_token()
    {
        var (client, email, token) = await SignInAsync();
        using var _ = client;

        var response = await LogoutAsync(client, new { refreshToken = token });

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await RefreshAsync(client, token)).StatusCode);
        var user = await UserAsync(email);
        Assert.Null(user.RefreshToken);
        Assert.Null(user.RefreshTokenExpiresAt);
        // A repeat answers the same.
        Assert.Equal(HttpStatusCode.NoContent, (await LogoutAsync(client, new { refreshToken = token })).StatusCode);
    }

    [Fact]
    public async Task Logout_with_an_old_token_keeps_the_newer_session()
    {
        var (client, email, old) = await SignInAsync();
        using var _ = client;
        var newer = await LoginRefreshTokenAsync(client, email);

        var response = await LogoutAsync(client, new { refreshToken = old });

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await RefreshAsync(client, newer)).StatusCode);
    }

    [Theory]
    [InlineData("{\"refreshToken\":\"not-a-token\"}")]
    [InlineData("{\"refreshToken\":\"\"}")]
    [InlineData("{\"refreshToken\":null}")]
    [InlineData("{}")]
    [InlineData(null)]
    public async Task Logout_always_answers_204_and_touches_nobody_else(string? body)
    {
        var (client, email, token) = await SignInAsync();
        using var _ = client;

        var response = await client.PostAsync(
            "/auth/logout", body is null ? null : new StringContent(body, Encoding.UTF8, "application/json"), Ct);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(token, (await UserAsync(email)).RefreshToken);
    }

    [Fact]
    public async Task Logout_is_rate_limited_apart_from_login()
    {
        await using var factory = fixture.Factory.WithWebHostBuilder(b =>
        {
            b.UseSetting("RateLimiting:Logout:PermitLimit", "2");
            b.UseSetting("RateLimiting:Login:PermitLimit", "2");
        });
        using var client = factory.CreateClient();

        for (var i = 0; i < 2; i++)
            Assert.Equal(HttpStatusCode.NoContent, (await LogoutAsync(client, new { })).StatusCode);

        Assert.Equal(HttpStatusCode.TooManyRequests, (await LogoutAsync(client, new { })).StatusCode);
        var login = await client.PostAsJsonAsync("/auth/login", new { email = "x@tests.local", password = "x" }, Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, login.StatusCode);
    }

    // ---- input limits ---------------------------------------------------------------------

    [Theory]
    [InlineData("/reservations")]
    [InlineData("/reservations/walk-in")]
    public async Task Fields_at_their_maximum_are_accepted(string path)
    {
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var s = await CreateAsync(fixture, factory);
        var body = Booking(s);
        body["customerName"] = new string('a', 201);
        body["customerPhone"] = new string('1', 50);
        body["customerEmail"] = new string('a', 251) + "@x.rs";
        body["notes"] = new string('n', 500);
        // Walk-in has no plate and ignores it.
        body["plateNumber"] = "  " + new string('A', 16) + "  ";

        var response = await s.Client.PostAsJsonAsync(path, body, Ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Theory]
    [InlineData("/reservations", "customerName", 202)]
    [InlineData("/reservations", "customerPhone", 51)]
    [InlineData("/reservations", "customerEmail", 257)]
    [InlineData("/reservations", "notes", 501)]
    [InlineData("/reservations", "plateNumber", 17)]
    [InlineData("/reservations", "tenantSlug", 101)]
    [InlineData("/reservations/walk-in", "customerName", 202)]
    [InlineData("/reservations/walk-in", "customerPhone", 51)]
    [InlineData("/reservations/walk-in", "customerEmail", 257)]
    [InlineData("/reservations/walk-in", "notes", 501)]
    public async Task A_field_over_its_maximum_is_400_and_stores_nothing(string path, string field, int length)
    {
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var s = await CreateAsync(fixture, factory);
        var body = Booking(s);
        body[field] = field == "customerEmail" ? new string('a', length - 5) + "@x.rs" : new string('A', length);

        var response = await s.Client.PostAsJsonAsync(path, body, Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(0, await s.QueryAsync(db =>
            db.Customers.IgnoreQueryFilters().CountAsync(c => c.TenantId == s.Tenant.Id, Ct)));
    }

    // The test server does not enforce body sizes, so this one runs on Kestrel.
    [Theory]
    [InlineData("/reservations")]
    [InlineData("/reservations/walk-in")]
    public async Task A_body_over_16_KB_is_413(string path)
    {
        using var s = await CreateAsync(fixture);
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        factory.UseKestrel(0);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", s.StaffToken);
        var body = Booking(s);
        body["ignored"] = new string('x', 17 * 1024);

        var response = await client.PostAsJsonAsync(path, body, Ct);

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
    }

    // ---- logs -------------------------------------------------------------------------------

    [Fact]
    public async Task Changing_a_customer_email_logs_no_address()
    {
        var log = new CapturingLogger<CustomerAuthController>();
        await using var factory = fixture.Factory.WithWebHostBuilder(b =>
            b.ConfigureTestServices(x => x.AddSingleton<ILogger<CustomerAuthController>>(log)));
        using var client = factory.CreateClient();
        var email = $"old-{Guid.NewGuid():N}@tests.local";
        var registered = await client.PostAsJsonAsync("/auth/customer/register",
            new { firstName = "Pera", lastName = "Perić", email, phoneNumber = "0601234567", password = "Test123!" }, Ct);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(
            "Bearer", (await JsonAsync(registered)).GetProperty("accessToken").GetString());

        var response = await client.PutAsJsonAsync("/auth/customer/me/email",
            new { newEmail = "new-" + email, currentPassword = "Test123!" }, Ct);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        var message = Assert.Single(log.Messages);
        Assert.DoesNotContain("@", message);
        Assert.DoesNotContain("Pera", message);
    }

    [Fact]
    public async Task Tenant_bootstrap_logs_no_address()
    {
        var log = new CapturingLogger<SecurityAuditTests>();
        var slug = "boot-" + Guid.NewGuid().ToString("N")[..10];
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Bootstrap:TenantName"] = "Perionica",
            ["Bootstrap:TenantSlug"] = slug,
            ["Bootstrap:OpeningTime"] = "08:00",
            ["Bootstrap:ClosingTime"] = "18:00",
            ["Bootstrap:OwnerEmail"] = $"owner@{slug}.rs",
            ["Bootstrap:OwnerPassword"] = "OwnerPass123!",
            ["Bootstrap:WorkerEmail"] = $"worker@{slug}.rs",
            ["Bootstrap:WorkerPassword"] = "WorkerPass123!",
            ["Bootstrap:BayName"] = "Boks 1",
        }).Build();
        var options = TenantBootstrap.ReadOptions(config, log);
        Assert.NotNull(options);
        using var scope = fixture.Factory.Services.CreateScope();

        var result = await TenantBootstrap.RunAsync(
            scope.ServiceProvider.GetRequiredService<AppDbContext>(), options, log, Ct);

        Assert.Equal(TenantBootstrapResult.Created, result);
        Assert.NotEmpty(log.Messages);
        Assert.All(log.Messages, m => Assert.DoesNotContain("@", m));
    }

    [Theory]
    [InlineData("{\"name\":\"validation_error\",\"message\":\"Only to kupac@tests.local\"}", "validation_error")]
    [InlineData("kupac@tests.local is not allowed", "unknown")]
    public async Task A_refused_email_logs_no_address(string answer, string expected)
    {
        var log = new CapturingLogger<ResendEmailService>();
        var service = new ResendEmailService(
            new StubHttpClientFactory(answer), new ConfigurationBuilder().Build(), log);

        var sent = await service.SendBookingConfirmationAsync(new BookingConfirmationEmail(
            "kupac@tests.local", "Kupac", "Pranje", 1000, null, DateTime.UtcNow, "Perionica", null, null), Ct);

        Assert.False(sent);
        var message = Assert.Single(log.Messages);
        Assert.Contains(expected, message);
        Assert.DoesNotContain("@", message);
    }

    // ---- terminal session rate limit --------------------------------------------------------

    [Fact]
    public async Task Thirty_pin_requests_a_minute_pass_and_the_next_is_429()
    {
        using var s = await CreateAsync(fixture);
        s.UseStaffToken();

        // One was used by the scenario's own PIN.
        for (var i = 0; i < 29; i++)
            Assert.Equal(HttpStatusCode.OK, (await PinAsync(s.Client, s.WorkerId, Pin)).StatusCode);
        var rejected = await PinAsync(s.Client, s.WorkerId, Pin);

        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);
        var body = await JsonAsync(rejected);
        Assert.False(string.IsNullOrWhiteSpace(body.GetProperty("error").GetString()));
        Assert.InRange(body.GetProperty("retryAfterSeconds").GetInt32(), 1, 60);
    }

    [Fact]
    public async Task The_pin_limit_counts_per_account_not_per_address()
    {
        await using var factory = fixture.Factory.WithWebHostBuilder(b =>
            b.UseSetting("RateLimiting:TerminalSession:PermitLimit", "2"));
        // Uses one of the worker account's two requests and returns its terminal token.
        using var s = await CreateAsync(fixture, factory);
        using var second = factory.CreateClient();
        var email = await _data.CreateUserAsync(s.Tenant.Id, "Owner");
        second.DefaultRequestHeaders.Authorization = new("Bearer", await _data.LoginAsync(second, email));

        // The terminal token and the account share one count.
        Assert.Equal(HttpStatusCode.OK, (await PinAsync(s.Client, s.WorkerId, Pin)).StatusCode);
        s.UseStaffToken();
        Assert.Equal(HttpStatusCode.TooManyRequests, (await PinAsync(s.Client, s.WorkerId, Pin)).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await PinAsync(second, s.WorkerId, Pin)).StatusCode);

        // Requests without a token are refused, not counted.
        using var anonymous = factory.CreateClient();
        for (var i = 0; i < 4; i++)
            Assert.Equal(HttpStatusCode.Unauthorized, (await PinAsync(anonymous, s.WorkerId, Pin)).StatusCode);
    }

    // ---- helpers ------------------------------------------------------------------------------

    private static Task<HttpResponseMessage> PinAsync(HttpClient client, Guid workerId, string pin) =>
        client.PostAsJsonAsync("/terminal/session", new { workerId, pin }, Ct);

    private static Task<HttpResponseMessage> CorrectAsync(WashScenario s, Guid id, decimal priceRsd) =>
        s.Client.PatchAsJsonAsync($"/washes/{id}", new { paymentMethod = 0, priceRsd, reason = "Izmena" }, Ct);

    private static string Today() =>
        TimeZoneInfo.ConvertTimeBySystemTimeZoneId(DateTime.UtcNow, "Europe/Belgrade").ToString("yyyy-MM-dd");

    private static Dictionary<string, object?> Booking(WashScenario s) => new()
    {
        ["tenantSlug"] = s.Tenant.Slug,
        ["serviceId"] = s.Service.Id,
        ["bayId"] = s.Bay.Id,
        ["startsAt"] = "2030-01-15T09:00:00Z",
        ["customerName"] = "Test Customer",
        ["customerPhone"] = "06" + Random.Shared.Next(10_000_000, 100_000_000),
        ["customerEmail"] = "kupac@tests.local",
    };

    private async Task<(HttpClient Client, string Email, string RefreshToken)> SignInAsync()
    {
        var tenant = await _data.CreateTenantAsync();
        var email = await _data.CreateUserAsync(tenant.Id, "Owner");
        var client = fixture.Factory.CreateClient();
        return (client, email, await LoginRefreshTokenAsync(client, email));
    }

    private static async Task<string> LoginRefreshTokenAsync(HttpClient client, string email)
    {
        var response = await client.PostAsJsonAsync("/auth/login", new { email, password = "Test123!" }, Ct);
        return (await JsonAsync(response)).GetProperty("refreshToken").GetString()!;
    }

    private static Task<HttpResponseMessage> LogoutAsync(HttpClient client, object body) =>
        client.PostAsJsonAsync("/auth/logout", body, Ct);

    private static Task<HttpResponseMessage> RefreshAsync(HttpClient client, string refreshToken) =>
        client.PostAsJsonAsync("/auth/refresh", new { refreshToken }, Ct);

    private async Task<Modules.Auth.Entities.User> UserAsync(string email)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Users.IgnoreQueryFilters().SingleAsync(u => u.Email == email, Ct);
    }

    private sealed class CapturingLogger<T> : ILogger<T>
    {
        private readonly List<string> _messages = [];

        public IReadOnlyList<string> Messages
        {
            get { lock (_messages) return _messages.ToArray(); }
        }

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            lock (_messages) _messages.Add(formatter(state, exception));
        }
    }

    private sealed class StubHttpClientFactory(string answer) : HttpMessageHandler, IHttpClientFactory
    {
        public HttpClient CreateClient(string name) =>
            new(this, disposeHandler: false) { BaseAddress = new Uri("https://resend.invalid/") };

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.Forbidden) { Content = new StringContent(answer) });
    }
}
