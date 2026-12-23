using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;
using Serilog.Core;
using Serilog.Events;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Auth.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// S1: an answer to /auth/refresh that gets lost must not sign the tablet out. The
// replaced token works once more, for 5 minutes.
[Collection(ApiCollection.Name)]
public sealed class RefreshGraceTests : IDisposable
{
    private const string Start = "2026-12-23T08:00:00Z";

    private readonly PostgresFixture _fixture;
    private readonly TestData _data;
    private readonly MovableClock _clock = new(Start);
    private readonly WebApplicationFactory<Program> _factory;
    private readonly HttpClient _client;

    public RefreshGraceTests(PostgresFixture fixture)
    {
        _fixture = fixture;
        _data = new(fixture);
        _factory = _clock.Factory(fixture);
        _client = _factory.CreateClient();
    }

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public void Dispose()
    {
        _client.Dispose();
        _factory.Dispose();
    }

    [Fact]
    public async Task After_a_lost_answer_the_old_token_works_once()
    {
        var (_, old) = await SignInAsync();
        var lost = await RotateAsync(old);

        var again = await RotateAsync(old);

        await AssertRefusedAsync(old);
        // The token nobody received is revoked with it.
        await AssertRefusedAsync(lost);
        await RotateAsync(again);
    }

    [Theory]
    [InlineData("2026-12-23T08:04:59Z", HttpStatusCode.OK)]
    [InlineData("2026-12-23T08:05:00Z", HttpStatusCode.Unauthorized)]
    [InlineData("2026-12-23T09:00:00Z", HttpStatusCode.Unauthorized)]
    public async Task The_old_token_works_for_less_than_5_minutes(string at, HttpStatusCode expected)
    {
        var (_, old) = await SignInAsync();
        var current = await RotateAsync(old);

        _clock.Set(at);

        Assert.Equal(expected, (await RefreshAsync(old)).StatusCode);
        if (expected == HttpStatusCode.Unauthorized) await RotateAsync(current);
    }

    // The row is locked from outside until all three requests wait for it, so they
    // really meet: the first rotates, the second gets the one extra use.
    [Fact]
    public async Task Of_three_requests_waiting_on_one_token_two_pass_and_one_session_is_left()
    {
        var (email, token) = await SignInAsync();

        var responses = await RaceAsync(email, token, 3);

        Assert.Equal(
            [HttpStatusCode.OK, HttpStatusCode.OK, HttpStatusCode.Unauthorized],
            responses.Select(r => r.StatusCode).Order());
        var issued = new List<string>();
        foreach (var response in responses.Where(r => r.IsSuccessStatusCode))
            issued.Add(await TokenAsync(response));
        var user = await UserAsync(email);
        // Used up: kept for sign-out only.
        Assert.Equal(token, user.PreviousRefreshToken);
        Assert.Null(user.PreviousRefreshTokenExpiresAt);
        var live = Assert.Single(issued, t => t == user.RefreshToken);
        await AssertRefusedAsync(Assert.Single(issued, t => t != live));
        await RotateAsync(live);
    }

    [Fact]
    public async Task Parallel_requests_with_the_old_token_pass_only_once()
    {
        var (email, old) = await SignInAsync();
        await RotateAsync(old);

        var responses = await RaceAsync(email, old, 3);

        var passed = Assert.Single(responses, r => r.IsSuccessStatusCode);
        Assert.All(responses.Where(r => r != passed), r => Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode));
        Assert.Equal((await UserAsync(email)).RefreshToken, await TokenAsync(passed));
    }

    [Fact]
    public async Task Sign_out_with_a_used_up_token_ends_the_session()
    {
        var (email, old) = await SignInAsync();
        await RotateAsync(old);
        var again = await RotateAsync(old);

        await LogoutAsync(old);

        AssertNoSession(await UserAsync(email));
        await AssertRefusedAsync(again);
    }

    // The sign-out waits behind the refresh that is spending the same token.
    [Fact]
    public async Task Sign_out_during_the_extra_use_ends_the_new_session()
    {
        var (email, old) = await SignInAsync();
        await RotateAsync(old);

        var responses = await RaceAsync(email, () => RefreshAsync(old), () => PostLogoutAsync(old));

        Assert.Equal(HttpStatusCode.NoContent, responses[1].StatusCode);
        var issued = await TokenAsync(responses[0]);
        AssertNoSession(await UserAsync(email));
        await AssertRefusedAsync(issued);
    }

    [Fact]
    public async Task An_abandoned_refresh_changes_nothing_and_logs_no_error()
    {
        var (email, token) = await SignInAsync();
        var log = new CapturingSink();
        await using var factory = _factory.WithWebHostBuilder(b =>
            b.ConfigureTestServices(x => x.AddSingleton<ILogEventSink>(log)));
        using var client = factory.CreateClient();
        using var abandon = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        using (var scope = _fixture.Factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            await using var transaction = await LockUserAsync(db, email);
            var request = client.PostAsJsonAsync("/auth/refresh", new { refreshToken = token }, abandon.Token);
            await WaitForAsync(async () => await LockWaitersAsync() == 1, "The request did not reach the row lock.");

            await abandon.CancelAsync();

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => request);
            // The query is cancelled while the row is still locked.
            await WaitForAsync(async () => await LockWaitersAsync() == 0, "The query was not cancelled.");
            await transaction.CommitAsync(Ct);
        }

        // Serilog writes this one when the server is done with the request.
        await WaitForAsync(
            () => Task.FromResult(log.Events.Any(e => e.Properties.ContainsKey("StatusCode"))),
            "The request did not finish.");
        Assert.DoesNotContain(log.Events, e => e.Level >= LogEventLevel.Error);
        Assert.Equal(token, (await UserAsync(email)).RefreshToken);
        await RotateAsync(token);
    }

    [Theory]
    [InlineData(false, Start)]
    [InlineData(true, Start)]
    // A tablet that lost the answer signs out later and holds only the old token.
    [InlineData(true, "2026-12-23T11:00:00Z")]
    public async Task Sign_out_with_either_token_ends_the_session(bool withOld, string at)
    {
        var (email, old) = await SignInAsync();
        var current = await RotateAsync(old);
        _clock.Set(at);

        await LogoutAsync(withOld ? old : current);

        AssertNoSession(await UserAsync(email));
        await AssertRefusedAsync(old);
        await AssertRefusedAsync(current);
    }

    [Fact]
    public async Task A_new_sign_in_drops_the_old_token()
    {
        var (email, old) = await SignInAsync();
        var replaced = await RotateAsync(old);

        var fresh = await LoginAsync(email);

        Assert.Null((await UserAsync(email)).PreviousRefreshToken);
        await AssertRefusedAsync(old);
        await AssertRefusedAsync(replaced);
        // And signing out with it leaves the new session alone.
        await LogoutAsync(old);
        await RotateAsync(fresh);
    }

    [Fact]
    public async Task The_old_token_never_outlives_its_own_validity()
    {
        var (email, old) = await SignInAsync();
        // One minute before the 7 days of the first token are over.
        _clock.Set("2026-12-30T07:59:00Z");
        await RotateAsync(old);

        var user = await UserAsync(email);
        Assert.Equal(MovableClock.Utc("2026-12-30T08:00:00Z"), user.PreviousRefreshTokenExpiresAt!.Value.UtcDateTime);
        _clock.Set("2026-12-30T08:00:00Z");
        await AssertRefusedAsync(old);
    }

    [Fact]
    public async Task An_expired_session_is_not_refreshed()
    {
        var (_, token) = await SignInAsync();

        _clock.Set("2026-12-30T08:00:01Z");

        await AssertRefusedAsync(token);
    }

    [Fact]
    public async Task One_users_tokens_do_not_touch_another_session()
    {
        var (emailA, oldA) = await SignInAsync();
        var (emailB, oldB) = await SignInAsync();
        var currentB = await RotateAsync(oldB);
        await RotateAsync(oldA);
        await RotateAsync(oldA);

        await LogoutAsync(oldA);
        await LogoutAsync((await UserAsync(emailA)).RefreshToken!);

        AssertNoSession(await UserAsync(emailA));
        var b = await UserAsync(emailB);
        Assert.Equal(currentB, b.RefreshToken);
        Assert.Equal(oldB, b.PreviousRefreshToken);
        await RotateAsync(oldB);
    }

    // ---- helpers ------------------------------------------------------------------------------

    private async Task<(string Email, string RefreshToken)> SignInAsync()
    {
        var tenant = await _data.CreateTenantAsync();
        var email = await _data.CreateUserAsync(tenant.Id, "Owner");
        return (email, await LoginAsync(email));
    }

    private async Task<string> LoginAsync(string email) =>
        await TokenAsync(await _client.PostAsJsonAsync("/auth/login", new { email, password = "Test123!" }, Ct));

    private Task<HttpResponseMessage> RefreshAsync(string refreshToken) =>
        _client.PostAsJsonAsync("/auth/refresh", new { refreshToken }, Ct);

    private async Task<string> RotateAsync(string refreshToken) =>
        await TokenAsync(await RefreshAsync(refreshToken));

    private async Task AssertRefusedAsync(string refreshToken) =>
        Assert.Equal(HttpStatusCode.Unauthorized, (await RefreshAsync(refreshToken)).StatusCode);

    private Task<HttpResponseMessage> PostLogoutAsync(string refreshToken) =>
        _client.PostAsJsonAsync("/auth/logout", new { refreshToken }, Ct);

    private async Task LogoutAsync(string refreshToken) =>
        Assert.Equal(HttpStatusCode.NoContent, (await PostLogoutAsync(refreshToken)).StatusCode);

    private static async Task<string> TokenAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<JsonElement>(Ct)).GetProperty("refreshToken").GetString()!;
    }

    private Task<HttpResponseMessage[]> RaceAsync(string email, string refreshToken, int count) =>
        RaceAsync(email, Enumerable.Repeat(() => RefreshAsync(refreshToken), count).ToArray());

    // Each request is started once the one before it waits for the lock, so they
    // get the row in this order.
    private async Task<HttpResponseMessage[]> RaceAsync(
        string email, params Func<Task<HttpResponseMessage>>[] sends)
    {
        using var scope = _fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        await using var transaction = await LockUserAsync(db, email);

        var requests = new List<Task<HttpResponseMessage>>();
        foreach (var send in sends)
        {
            requests.Add(send());
            await WaitForAsync(
                async () => await LockWaitersAsync() == requests.Count, "A request did not reach the row lock.");
        }

        await transaction.CommitAsync(Ct);
        return await Task.WhenAll(requests);
    }

    private static async Task<IDbContextTransaction> LockUserAsync(AppDbContext db, string email)
    {
        var transaction = await db.Database.BeginTransactionAsync(Ct);
        await db.Database.ExecuteSqlAsync($"""SELECT 1 FROM "Users" WHERE "Email" = {email} FOR UPDATE""", Ct);
        return transaction;
    }

    private async Task<int> LockWaitersAsync()
    {
        using var scope = _fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Database
            .SqlQueryRaw<int>(
                """SELECT count(*)::int AS "Value" FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'""")
            .SingleAsync(Ct);
    }

    private static async Task WaitForAsync(Func<Task<bool>> condition, string failure)
    {
        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (!await condition())
        {
            Assert.True(DateTime.UtcNow < deadline, failure);
            await Task.Delay(20, Ct);
        }
    }

    private sealed class CapturingSink : ILogEventSink
    {
        private readonly ConcurrentQueue<LogEvent> _events = new();

        public IReadOnlyCollection<LogEvent> Events => _events.ToArray();

        public void Emit(LogEvent logEvent) => _events.Enqueue(logEvent);
    }

    private async Task<User> UserAsync(string email)
    {
        using var scope = _fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Users.IgnoreQueryFilters().SingleAsync(u => u.Email == email, Ct);
    }

    private static void AssertNoSession(User user)
    {
        Assert.Null(user.RefreshToken);
        Assert.Null(user.RefreshTokenExpiresAt);
        Assert.Null(user.PreviousRefreshToken);
        Assert.Null(user.PreviousRefreshTokenExpiresAt);
    }
}
