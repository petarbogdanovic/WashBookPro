using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// One signed-in identity of each kind, all of the same tenant. Tokens live 15 minutes,
// far longer than the class runs.
public sealed class CallerTokens(PostgresFixture fixture) : IAsyncLifetime
{
    private readonly Dictionary<Caller, string> _tokens = [];

    public string this[Caller caller] => _tokens[caller];

    public async ValueTask InitializeAsync()
    {
        var ct = TestContext.Current.CancellationToken;

        // The tablet signed in as the owner: the terminal token must not inherit that.
        using var scenario = await WashScenario.CreateAsync(fixture, role: "Owner");
        _tokens[Caller.Owner] = scenario.StaffToken;
        _tokens[Caller.Terminal] = scenario.Client.DefaultRequestHeaders.Authorization!.Parameter!;

        var workerEmail = await scenario.Data.CreateUserAsync(scenario.Tenant.Id, "Worker");
        _tokens[Caller.Worker] = await scenario.Data.LoginAsync(scenario.Client, workerEmail);

        using var client = fixture.Factory.CreateClient();
        var response = await client.PostAsJsonAsync("/auth/customer/register", new
        {
            firstName = "Test",
            lastName = "Customer",
            email = $"customer-{Guid.NewGuid():N}@tests.local",
            password = "Test123!",
            phoneNumber = "0601234567",
        }, ct);
        response.EnsureSuccessStatusCode();
        _tokens[Caller.Customer] =
            (await response.Content.ReadFromJsonAsync<JsonElement>(ct)).GetProperty("accessToken").GetString()!;
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}

// Who may call what (ADR-027, ADR-032). The table is in Infrastructure/EndpointTable.cs.
[Collection(ApiCollection.Name)]
public sealed class RolesTests(PostgresFixture fixture, CallerTokens tokens) : IClassFixture<CallerTokens>
{
    private const string PinRequiredError = "Potreban je PIN radnika.";
    private const string OwnerOnlyVoidError = "Pranje može da stornira samo vlasnik.";
    private const string VoidEndpoint = "POST /washes/{id}/void";

    private static readonly Caller[] SignedIn = [Caller.Customer, Caller.Worker, Caller.Owner, Caller.Terminal];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static TheoryData<string> Protected() =>
        [.. EndpointTable.All.Where(e => !e.IsPublic()).Select(e => e.Key)];

    private static IEnumerable<ApiEndpoint> StaffEndpoints =>
        EndpointTable.All.Where(e => !e.IsPublic() && !e.Allowed.Contains(Caller.Customer));

    public static TheoryData<string> Staff() => [.. StaffEndpoints.Select(e => e.Key)];

    public static TheoryData<string, string> StaffWithoutATenant()
    {
        var data = new TheoryData<string, string>();
        foreach (var endpoint in StaffEndpoints)
        foreach (var tenantClaim in new[] { "missing", "unknown", "malformed" })
            data.Add(endpoint.Key, tenantClaim);
        return data;
    }

    // ---- inventory --------------------------------------------------------------

    [Fact]
    public void Every_endpoint_of_the_app_is_in_the_role_table()
    {
        var running = RunningEndpoints();
        var table = EndpointTable.All.Select(e => e.Key).ToList();

        var missing = running.Keys.Except(table).Order().ToList();
        var stale = table.Except(running.Keys).Order().ToList();

        Assert.True(missing.Count == 0,
            "Endpoints without a decision about roles. Add each to EndpointTable.All: " + string.Join(", ", missing));
        Assert.True(stale.Count == 0,
            "EndpointTable.All lists endpoints the app no longer has: " + string.Join(", ", stale));
        Assert.Equal(table.Count, table.Distinct().Count());
    }

    [Fact]
    public void Only_the_endpoints_marked_public_are_open_without_a_login()
    {
        foreach (var (key, metadata) in RunningEndpoints())
        {
            var open = metadata.GetMetadata<IAllowAnonymous>() is not null
                || metadata.GetMetadata<IAuthorizeData>() is null;

            Assert.True(open == EndpointTable.Find(key).IsPublic(),
                $"{key}: the app says open = {open}, the table says otherwise.");
        }
    }

    // ---- no usable token ----------------------------------------------------------

    [Theory]
    [MemberData(nameof(Protected))]
    public async Task No_expired_or_foreign_token_is_401(string key)
    {
        var endpoint = EndpointTable.Find(key);
        var role = endpoint.Allowed.Contains(Caller.Customer) ? "Customer" : "Owner";
        var tenant = Guid.NewGuid().ToString();
        using var client = fixture.Factory.CreateClient();

        foreach (var (name, token) in new (string, string?)[]
        {
            ("no token", null),
            ("expired", Forge(role, tenant, expiresIn: TimeSpan.FromMinutes(-1))),
            ("another key", Forge(role, tenant, secret: "another-secret-" + new string('x', 64))),
        })
        {
            var (status, _) = await SendAsync(client, endpoint, token);

            Assert.True(status == HttpStatusCode.Unauthorized, $"{key} with {name}: {(int)status}");
        }
    }

    // The forged tokens above are refused for the reason given, not for their shape.
    [Fact]
    public async Task A_forged_token_with_the_right_key_and_lifetime_is_accepted()
    {
        using var client = fixture.Factory.CreateClient();

        var (status, _) = await SendAsync(
            client, EndpointTable.Find("GET /bays"), Forge("Owner", Guid.NewGuid().ToString()));

        Assert.Equal(HttpStatusCode.OK, status);
    }

    // ---- every identity against every protected endpoint --------------------------

    [Theory]
    [MemberData(nameof(Protected))]
    public async Task Each_identity_gets_in_or_is_refused_as_the_table_says(string key)
    {
        var endpoint = EndpointTable.Find(key);
        using var client = fixture.Factory.CreateClient();

        foreach (var caller in SignedIn)
        {
            // Random ids and an empty body: an admitted request changes nothing.
            var (status, body) = await SendAsync(client, endpoint, tokens[caller]);
            var answer = $"{key} as {caller}: {(int)status} {body}";

            if (endpoint.NeedsPin?.Contains(caller) == true)
            {
                Assert.True(status == HttpStatusCode.Forbidden && Error(body) == PinRequiredError, answer);
            }
            else if (endpoint.Allowed.Contains(caller))
            {
                Assert.True(
                    status is not (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden) && (int)status < 500,
                    answer);
            }
            else if (key == VoidEndpoint && caller != Caller.Customer)
            {
                Assert.True(status == HttpStatusCode.Forbidden && Error(body) == OwnerOnlyVoidError, answer);
            }
            else
            {
                // A refusal by role has no body, which tells it apart from the PIN one.
                Assert.True(status == HttpStatusCode.Forbidden && body.Length == 0, answer);
            }
        }
    }

    [Fact]
    public void A_terminal_token_issued_on_an_owners_tablet_has_only_the_worker_role()
    {
        var claims = new JwtSecurityTokenHandler().ReadJwtToken(tokens[Caller.Terminal]).Claims.ToList();

        Assert.Equal(["Worker"], claims.Where(c => c.Type == ClaimTypes.Role).Select(c => c.Value));
        Assert.Single(claims, c => c.Type == "worker_id");
    }

    // ---- the requests of the table, sent by the tenant that owns the data -----------

    // Without this a refusal below could come from a request that fails for anybody.
    [Theory]
    [MemberData(nameof(Staff))]
    public async Task The_tables_request_is_accepted_for_the_rightful_owner(string key)
    {
        var endpoint = EndpointTable.Find(key);
        var (owner, targets) = await ArrangeTargetsAsync(endpoint);
        using var _ = owner;
        var token = endpoint.NeedsPin?.Contains(Caller.Owner) == true
            ? owner.Client.DefaultRequestHeaders.Authorization!.Parameter!
            : owner.StaffToken;
        var before = await TenantSnapshot.TakeAsync(owner);
        using var client = fixture.Factory.CreateClient();

        var (status, body) = await SendAsync(client, endpoint, token, targets);

        Assert.True((int)status is >= 200 and < 300, $"{key} by the owning tenant: {(int)status} {body}");
        // A write has to write, or "nothing changed" would prove nothing. A PIN entry does not.
        if (endpoint.Method != "GET" && key != "POST /terminal/session")
            Assert.NotEqual(before, await TenantSnapshot.TakeAsync(owner));
    }

    // ---- staff token that names no existing tenant --------------------------------

    [Theory]
    [MemberData(nameof(StaffWithoutATenant))]
    public async Task Staff_token_without_a_real_tenant_gets_no_data_and_no_500(string key, string tenantClaim)
    {
        var endpoint = EndpointTable.Find(key);
        var (victim, targets) = await ArrangeTargetsAsync(endpoint);
        using var _ = victim;
        var before = await TenantSnapshot.TakeAsync(victim);
        var tenant = tenantClaim switch
        {
            "missing" => null,
            "unknown" => Guid.NewGuid().ToString(),
            _ => "not-a-guid",
        };
        using var client = fixture.Factory.CreateClient();

        // The owner's account, and a tablet token naming the victim's worker.
        foreach (var (role, token) in new[]
        {
            ("Owner", Forge("Owner", tenant)),
            ("Worker", Forge("Worker", tenant, workerId: victim.WorkerId)),
        })
        {
            var (status, body) = await SendAsync(client, endpoint, token, targets);
            var answer = $"{key}, tenant {tenantClaim}: {(int)status} {body}";

            Assert.True((int)status < 500, answer);
            // A record named by its id is refused as such, not for the request's content.
            if (endpoint.Id != Resource.None)
                Assert.True(
                    status is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden or HttpStatusCode.NotFound,
                    answer);
            if (key == "POST /workers" && role == "Owner" && tenantClaim == "unknown")
                Assert.True(status == HttpStatusCode.Unauthorized, answer);
            foreach (var secret in new[] { victim.Tenant.Name, "Marko", "Test service", "Boks 1", "Seed" })
                Assert.DoesNotContain(secret, body);
            if (endpoint.Method == "GET" && status == HttpStatusCode.OK)
            {
                using var json = JsonDocument.Parse(body);
                if (json.RootElement.ValueKind == JsonValueKind.Array)
                    Assert.Empty(json.RootElement.EnumerateArray());
                else
                    Assert.All(
                        json.RootElement.EnumerateObject().SelectMany(p => p.Value.EnumerateObject()),
                        n => Assert.Equal(0, n.Value.GetDecimal()));
            }
        }

        Assert.Equal(before, await TenantSnapshot.TakeAsync(victim));
    }

    // ---- helpers ----------------------------------------------------------------

    // A tenant with every kind of record, each in the state the endpoint acts on. The
    // scenario's client carries the tablet token of an owner-signed tablet.
    private async Task<(WashScenario Owner, Targets Targets)> ArrangeTargetsAsync(ApiEndpoint endpoint)
    {
        var scenario = await WashScenario.CreateAsync(fixture, role: "Owner");
        // In the past and pending, so every reservation action is possible.
        var reservation = await scenario.Data.CreateReservationAsync(
            scenario.Tenant.Id, scenario.Bay.Id, scenario.Service.Id,
            new DateTime(2020, 1, 15, 9, 0, 0, DateTimeKind.Utc),
            new DateTime(2020, 1, 15, 9, 30, 0, DateTimeKind.Utc),
            ReservationStatus.Pending);
        var wash = await scenario.StartedAsync();
        // Only a wash in progress can be completed or extended, only a completed one corrected.
        if (endpoint.Route is not ("/washes/{id}/complete" or "/washes/{id}/extras"))
            Assert.Equal(HttpStatusCode.OK, (await scenario.CompleteAsync(wash)).StatusCode);

        // Only an existing logo can be deleted.
        if (endpoint.Key == "DELETE /tenant/logo")
            await scenario.Data.CreateLogoAsync(scenario.Tenant.Id);

        // The wash already has the scenario's service, so an extra has to be another one.
        var service = endpoint.Route == "/washes/{id}/extras"
            ? await scenario.Data.CreateServiceAsync(scenario.Tenant.Id, 15)
            : scenario.Service;

        return (scenario, new Targets(
            service.Id, scenario.Bay.Id, scenario.WorkerId, reservation.Id, wash));
    }

    // "GET /reservations/{id}" for every application endpoint of the running host.
    private Dictionary<string, EndpointMetadataCollection> RunningEndpoints()
    {
        var result = new Dictionary<string, EndpointMetadataCollection>();
        var source = fixture.Factory.Services.GetRequiredService<EndpointDataSource>();

        foreach (var endpoint in source.Endpoints.OfType<RouteEndpoint>())
        {
            var route = "/" + endpoint.RoutePattern.RawText!.TrimStart('/').ToLowerInvariant().Replace(":guid", "");
            if (EndpointTable.FrameworkRoutePrefixes.Any(p => route == p || route.StartsWith(p + "/")))
                continue;

            var methods = endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods ?? ["ANY"];
            foreach (var method in methods)
                result.Add($"{method} {route}", endpoint.Metadata);
        }

        Assert.NotEmpty(result);
        return result;
    }

    // Without targets: a random id and an empty body.
    private static async Task<(HttpStatusCode Status, string Body)> SendAsync(
        HttpClient client, ApiEndpoint endpoint, string? token, Targets? targets = null)
    {
        var id = targets is null ? Guid.NewGuid() : endpoint.Id switch
        {
            Resource.Service => targets.Service,
            Resource.Bay => targets.Bay,
            Resource.Worker => targets.Worker,
            Resource.Reservation => targets.Reservation,
            Resource.Wash => targets.Wash,
            _ => Guid.NewGuid(),
        };
        using var request = new HttpRequestMessage(
            new HttpMethod(endpoint.Method), endpoint.PathFor(id) + endpoint.Query);
        if (token is not null) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        if (endpoint.Method is "POST" or "PUT" or "PATCH")
        {
            object body = targets is null ? new { } : endpoint.Body?.Invoke(targets) ?? new { };
            // The logo is sent as it is, everything else as JSON.
            request.Content = body as HttpContent ?? JsonContent.Create(body);
        }

        try
        {
            using var response = await client.SendAsync(request, Ct);
            return (response.StatusCode, await response.Content.ReadAsStringAsync(Ct));
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // The test server rethrows what a real server would answer with a 500.
            Assert.Fail($"{endpoint.Key}: unhandled exception (500): {ex.GetType().Name}: {ex.InnerException?.Message ?? ex.Message}");
            throw;
        }
    }

    private static string? Error(string body)
    {
        if (body.Length == 0) return null;
        using var json = JsonDocument.Parse(body);
        return json.RootElement.TryGetProperty("error", out var error) ? error.GetString() : null;
    }

    private static string Forge(
        string role,
        string? tenantId,
        Guid? workerId = null,
        TimeSpan? expiresIn = null,
        string secret = TestConstants.JwtSecret)
    {
        var expires = DateTime.UtcNow + (expiresIn ?? TimeSpan.FromMinutes(10));
        List<Claim> claims = [new(JwtRegisteredClaimNames.Sub, Guid.NewGuid().ToString()), new(ClaimTypes.Role, role)];
        if (tenantId is not null) claims.Add(new Claim("tenant_id", tenantId));
        if (workerId is not null) claims.Add(new Claim("worker_id", workerId.Value.ToString()));

        var token = new JwtSecurityToken(
            issuer: "washbook-tests",
            audience: "washbook-tests",
            claims: claims,
            notBefore: expires.AddHours(-1),
            expires: expires,
            signingCredentials: new SigningCredentials(
                new SymmetricSecurityKey(Encoding.UTF8.GetBytes(secret)), SecurityAlgorithms.HmacSha256));
        return new JwtSecurityTokenHandler().WriteToken(token);
    }
}
