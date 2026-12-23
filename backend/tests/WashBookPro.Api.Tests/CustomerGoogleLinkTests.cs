using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Customers.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// Registration does not check the email, so a password set before the owner of the
// address signs in with Google may be somebody else's.
[Collection(ApiCollection.Name)]
public sealed class CustomerGoogleLinkTests(PostgresFixture fixture)
{
    private const string Password = "Test123!";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task The_first_Google_sign_in_removes_the_password()
    {
        using var client = CreateClient();
        var email = await RegisterAsync(client);

        await GoogleSignInAsync(client, email);

        var login = await LoginAsync(client, email, Password);
        var unknown = await LoginAsync(client, $"nobody-{Guid.NewGuid():N}@tests.local", Password);
        Assert.Equal(HttpStatusCode.Unauthorized, login.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, unknown.StatusCode);
        Assert.Equal(await ErrorAsync(unknown), await ErrorAsync(login));
        Assert.Null((await AccountAsync(email)).PasswordHash);
    }

    [Fact]
    public async Task The_first_Google_sign_in_ends_the_session_opened_with_the_password()
    {
        using var client = CreateClient();
        var email = await RegisterAsync(client);
        var old = await JsonAsync(await LoginAsync(client, email, Password));

        var google = await GoogleSignInAsync(client, email);

        Assert.Equal(HttpStatusCode.Unauthorized, (await RefreshAsync(client, old.GetProperty("refreshToken").GetString()!)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await RefreshAsync(client, google)).StatusCode);
    }

    [Fact]
    public async Task A_later_Google_sign_in_keeps_the_password()
    {
        using var client = CreateClient();
        var email = $"linked-{Guid.NewGuid():N}@tests.local";
        var googleId = Guid.NewGuid().ToString("N");
        // Linked before this rule existed: it has both.
        var hash = BCrypt.Net.BCrypt.HashPassword(Password);
        using (var scope = fixture.Factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.CustomerAccounts.Add(new CustomerAccount
            {
                Id = Guid.NewGuid(), Email = email, FirstName = "Pera", LastName = "Perić",
                PasswordHash = hash, GoogleId = googleId, CreatedAt = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync(Ct);
        }

        await GoogleSignInAsync(client, email, googleId);

        var account = await AccountAsync(email);
        Assert.Equal((hash, googleId), (account.PasswordHash, account.GoogleId));
        Assert.Equal(HttpStatusCode.OK, (await LoginAsync(client, email, Password)).StatusCode);
    }

    [Fact]
    public async Task A_second_Google_sign_in_changes_nothing_but_the_session()
    {
        using var client = CreateClient();
        var email = await RegisterAsync(client);
        var googleId = Guid.NewGuid().ToString("N");
        await GoogleSignInAsync(client, email, googleId);
        var first = await AccountAsync(email);

        var refreshToken = await GoogleSignInAsync(client, email, googleId);

        var second = await AccountAsync(email);
        Assert.Equal(
            (first.Id, first.GoogleId, first.PasswordHash, first.FirstName, first.LastName, first.PhoneNumber),
            (second.Id, second.GoogleId, second.PasswordHash, second.FirstName, second.LastName, second.PhoneNumber));
        Assert.Equal(refreshToken, second.RefreshToken);
    }

    // Each of these reads the account, and Google signs in before it writes.
    [Theory]
    [InlineData("password")]
    [InlineData("email")]
    [InlineData("profile")]
    [InlineData("login")]
    [InlineData("refresh")]
    public async Task A_request_that_read_the_account_before_the_link_restores_nothing(string action)
    {
        var between = new BeforeAccountSave();
        await using var factory = FactoryWith(between);
        using var client = CreateClient(factory);
        using var googleClient = CreateClient(factory);
        var email = await RegisterAsync(client);
        var session = await JsonAsync(await LoginAsync(client, email, Password));
        client.DefaultRequestHeaders.Authorization = new("Bearer", session.GetProperty("accessToken").GetString());
        var registered = await AccountAsync(email);
        var google = string.Empty;
        between.Arm(async () => google = await GoogleSignInAsync(googleClient, email, factory: factory));

        var response = action switch
        {
            "password" => await client.PutAsJsonAsync("/auth/customer/me/password",
                new { currentPassword = Password, newPassword = "Other123!" }, Ct),
            "email" => await client.PutAsJsonAsync("/auth/customer/me/email",
                new { currentPassword = Password, newEmail = "new-" + email }, Ct),
            "profile" => await client.PutAsJsonAsync("/auth/customer/me", new { firstName = "Mika" }, Ct),
            "login" => await LoginAsync(client, email, Password),
            _ => await RefreshAsync(client, session.GetProperty("refreshToken").GetString()!),
        };

        Assert.True(between.Done);
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        // Nothing but the error: no token.
        var field = Assert.Single((await JsonAsync(response)).EnumerateObject());
        Assert.Equal(
            ("error", action switch
            {
                "password" or "email" => "Trenutna lozinka nije ispravna.",
                "login" => "Invalid credentials.",
                _ => "Invalid or expired refresh token.",
            }),
            (field.Name, field.Value.GetString()));
        var account = await AccountAsync(email);
        Assert.Equal(
            (null, google, email, registered.FirstName),
            (account.PasswordHash, account.RefreshToken, account.Email, account.FirstName));
        Assert.Equal(HttpStatusCode.OK, (await RefreshAsync(client, google)).StatusCode);
    }

    [Fact]
    public async Task A_password_changed_while_Google_signs_in_is_removed_too()
    {
        var between = new BeforeAccountSave();
        await using var factory = FactoryWith(between);
        using var client = CreateClient(factory);
        using var other = CreateClient(factory);
        var email = await RegisterAsync(client);
        var session = await JsonAsync(await LoginAsync(client, email, Password));
        other.DefaultRequestHeaders.Authorization = new("Bearer", session.GetProperty("accessToken").GetString());
        var changed = string.Empty;
        between.Arm(async () =>
        {
            var response = await other.PutAsJsonAsync("/auth/customer/me/password",
                new { currentPassword = Password, newPassword = "Other123!" }, Ct);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            changed = (await JsonAsync(response)).GetProperty("refreshToken").GetString()!;
        });

        var google = await GoogleSignInAsync(client, email, factory: factory);

        Assert.True(between.Done);
        var account = await AccountAsync(email);
        Assert.Equal((null, google), (account.PasswordHash, account.RefreshToken));
        Assert.NotNull(account.GoogleId);
        Assert.Equal(HttpStatusCode.Unauthorized, (await RefreshAsync(client, changed)).StatusCode);
    }

    // With an account that has a password, and with none yet for the address.
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Two_Google_sign_ins_at_once_both_succeed(bool registered)
    {
        var between = new BeforeAccountSave();
        await using var factory = FactoryWith(between);
        using var client = CreateClient(factory);
        using var other = CreateClient(factory);
        var email = registered ? await RegisterAsync(client) : $"new-{Guid.NewGuid():N}@tests.local";
        var googleId = Guid.NewGuid().ToString("N");
        var inner = string.Empty;
        between.Arm(async () => inner = await GoogleSignInAsync(other, email, googleId, factory));

        var outer = await GoogleSignInAsync(client, email, googleId, factory);

        Assert.True(between.Done);
        Assert.NotEqual(inner, outer);
        var account = await AccountAsync(email);
        Assert.Equal((null, googleId, outer), (account.PasswordHash, account.GoogleId, account.RefreshToken));
    }

    // Runs once, after a request has read and changed an account and before it is written.
    private sealed class BeforeAccountSave : SaveChangesInterceptor
    {
        private Func<Task>? _run;

        public bool Done { get; private set; }

        public void Arm(Func<Task> run) => _run = run;

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (_run is { } run && eventData.Context!.ChangeTracker.Entries<CustomerAccount>()
                    .Any(e => e.State is EntityState.Added or EntityState.Modified))
            {
                _run = null;
                await run();
                Done = true;
            }

            return result;
        }
    }

    private WebApplicationFactory<Program> FactoryWith(BeforeAccountSave interceptor) =>
        fixture.Factory.WithWebHostBuilder(b => b.ConfigureTestServices(
            x => x.ConfigureDbContext<AppDbContext>(o => o.AddInterceptors(interceptor))));

    private HttpClient CreateClient(WebApplicationFactory<Program>? factory = null) =>
        (factory ?? fixture.Factory).CreateClient(
            new WebApplicationFactoryClientOptions { AllowAutoRedirect = false, HandleCookies = false });

    // Stands in for Google: the cookie its handler would have left behind, then the real
    // endpoint that reads it. Returns the refresh token of the new session.
    private async Task<string> GoogleSignInAsync(
        HttpClient client, string email, string? googleId = null, WebApplicationFactory<Program>? factory = null)
    {
        var options = (factory ?? fixture.Factory).Services
            .GetRequiredService<IOptionsMonitor<CookieAuthenticationOptions>>().Get("ExternalCookie");
        var principal = new ClaimsPrincipal(new ClaimsIdentity(
            [
                new Claim(ClaimTypes.Email, email),
                new Claim(ClaimTypes.NameIdentifier, googleId ?? Guid.NewGuid().ToString("N")),
            ],
            "Google"));
        var cookie = options.TicketDataFormat.Protect(new AuthenticationTicket(principal, "ExternalCookie"));

        var request = new HttpRequestMessage(HttpMethod.Get, "/auth/google/complete");
        request.Headers.Add("Cookie", $"{options.Cookie.Name}={cookie}");
        var response = await client.SendAsync(request, Ct);

        Assert.Equal(HttpStatusCode.Redirect, response.StatusCode);
        return QueryHelpers.ParseQuery(response.Headers.Location!.Query)["refresh"].ToString();
    }

    private static async Task<string> RegisterAsync(HttpClient client)
    {
        var email = $"customer-{Guid.NewGuid():N}@tests.local";
        var response = await client.PostAsJsonAsync("/auth/customer/register",
            new { firstName = "Pera", lastName = "Perić", email, phoneNumber = "0601234567", password = Password }, Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return email;
    }

    private static Task<HttpResponseMessage> LoginAsync(HttpClient client, string email, string password) =>
        client.PostAsJsonAsync("/auth/customer/login", new { email, password }, Ct);

    private static Task<HttpResponseMessage> RefreshAsync(HttpClient client, string refreshToken) =>
        client.PostAsJsonAsync("/auth/customer/refresh", new { refreshToken }, Ct);

    private static Task<JsonElement> JsonAsync(HttpResponseMessage response) =>
        response.Content.ReadFromJsonAsync<JsonElement>(Ct);

    private static async Task<string?> ErrorAsync(HttpResponseMessage response) =>
        (await JsonAsync(response)).GetProperty("error").GetString();

    private async Task<CustomerAccount> AccountAsync(string email)
    {
        using var scope = fixture.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.CustomerAccounts.AsNoTracking().SingleAsync(c => c.Email == email, Ct);
    }
}
