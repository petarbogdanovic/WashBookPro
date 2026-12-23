using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reports.Entities;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// Isolation cases that the reservation, customer, wash and worker tests do not cover:
// services and bays, full row comparison, the tablet token, lists, smuggled tenant
// fields and the public slug endpoints.
[Collection(ApiCollection.Name)]
public sealed class TenantIsolationEndpointsTests(PostgresFixture fixture)
{
    private const string FutureDate = "2030-01-15";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class FixedTenantContext(Guid tenantId) : ITenantContext
    {
        public Guid? TenantId { get; } = tenantId;
    }

    // ---- another tenant's id in the route -----------------------------------------

    [Theory]
    [InlineData(Caller.Owner, "PATCH /services/{id}")]
    [InlineData(Caller.Owner, "DELETE /services/{id}")]
    [InlineData(Caller.Owner, "PATCH /bays/{id}")]
    [InlineData(Caller.Owner, "DELETE /bays/{id}")]
    [InlineData(Caller.Terminal, "PATCH /reservations/{id}/status", 1)]
    [InlineData(Caller.Terminal, "PATCH /reservations/{id}/status", 4)]
    [InlineData(Caller.Terminal, "DELETE /reservations/{id}")]
    [InlineData(Caller.Terminal, "POST /reservations/{id}/no-show")]
    [InlineData(Caller.Terminal, "POST /washes/{id}/complete")]
    [InlineData(Caller.Terminal, "PATCH /washes/{id}")]
    [InlineData(Caller.Owner, "PATCH /washes/{id}")]
    [InlineData(Caller.Owner, "POST /washes/{id}/void")]
    public async Task Other_tenants_id_is_answered_like_an_unknown_one_and_nothing_changes(
        Caller caller, string key, int? status = null)
    {
        using var a = await SignedInAsync(caller);
        using var b = await SignedInAsync(caller);
        var endpoint = EndpointTable.Find(key);
        var foreign = await CreateTargetAsync(b, endpoint);
        var body = status is null ? null : new { status };
        var (aBefore, bBefore) = (await TenantSnapshot.TakeAsync(a), await TenantSnapshot.TakeAsync(b));

        var foreignAnswer = await SendAsync(a.Client, endpoint, foreign, body);
        var unknownAnswer = await SendAsync(a.Client, endpoint, Guid.NewGuid(), body);

        Assert.Equal(HttpStatusCode.NotFound, foreignAnswer.Status);
        Assert.Equal(unknownAnswer, foreignAnswer);
        Assert.Equal(bBefore, await TenantSnapshot.TakeAsync(b));
        Assert.Equal(aBefore, await TenantSnapshot.TakeAsync(a));

        // Control: the very same request succeeds for the tenant that owns the record.
        var own = await SendAsync(b.Client, endpoint, foreign, body);
        Assert.True((int)own.Status is >= 200 and < 300, $"{key} by the owning tenant: {(int)own.Status} {own.Body}");
        Assert.NotEqual(bBefore, await TenantSnapshot.TakeAsync(b));
    }

    // ---- lists --------------------------------------------------------------------

    [Theory]
    [InlineData(Caller.Owner, "/bays")]
    [InlineData(Caller.Owner, "/services/manage")]
    [InlineData(Caller.Owner, "/workers")]
    [InlineData(Caller.Owner, "/terminal/workers")]
    [InlineData(Caller.Terminal, "/terminal/workers")]
    [InlineData(Caller.Owner, "/washes")]
    [InlineData(Caller.Worker, "/washes")]
    [InlineData(Caller.Terminal, "/washes")]
    [InlineData(Caller.Terminal, "/reservations")]
    public async Task List_holds_only_own_records_even_with_the_other_tenants_slug(Caller caller, string path)
    {
        using var a = await SignedInAsync(caller);
        using var b = await SignedInAsync(caller);
        var expected = await SeedListAsync(a, path);
        var foreign = await SeedListAsync(b, path);
        var query = path switch
        {
            "/washes" => $"?date={BelgradeToday()}&",
            "/reservations" => $"?date={FutureDate}&",
            _ => "?",
        };

        var response = await a.Client.GetAsync(
            $"{path}{query}tenantSlug={b.Tenant.Slug}&tenantId={b.Tenant.Id}", Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var ids = (await WashScenario.JsonAsync(response))
            .EnumerateArray().Select(x => x.GetProperty("id").GetGuid()).ToList();
        Assert.Equal([expected], ids);
        Assert.DoesNotContain(foreign, ids);
    }

    [Fact]
    public async Task Stats_are_the_same_with_the_other_tenants_slug()
    {
        using var a = await SignedInAsync(Caller.Owner);
        using var b = await SignedInAsync(Caller.Owner);
        var completed = await b.ReserveAsync(ReservationStatus.Completed);
        // Completed work and money come from the washes: without one, a leak would not show.
        await b.ExecuteAsync(db => db.Washes.Add(new Wash
        {
            Id = Guid.NewGuid(), TenantId = b.Tenant.Id, BayId = b.Bay.Id, ServiceId = b.Service.Id,
            PlateNumber = "NS123AB", StartedByWorkerId = b.WorkerId, StartedAt = completed.StartsAt,
            CompletedByWorkerId = b.WorkerId, CompletedAt = completed.EndsAt, ListPriceRsd = 1000, PriceRsd = 1000,
            PaymentMethod = PaymentMethod.Cash,
        }));
        await a.ReserveAsync();

        var plain = await a.Client.GetStringAsync($"/reservations/stats?date={FutureDate}", Ct);
        var smuggled = await a.Client.GetStringAsync(
            $"/reservations/stats?date={FutureDate}&tenantSlug={b.Tenant.Slug}&tenantId={b.Tenant.Id}", Ct);

        Assert.Equal(plain, smuggled);
        using var json = JsonDocument.Parse(smuggled);
        Assert.Equal(1, json.RootElement.GetProperty("today").GetProperty("total").GetInt32());
        Assert.Equal(0, json.RootElement.GetProperty("today").GetProperty("completed").GetInt32());
        Assert.Equal(0, json.RootElement.GetProperty("today").GetProperty("revenueRsd").GetDecimal());
    }

    // ---- a tenant named in the request is ignored ----------------------------------

    [Theory]
    [InlineData("POST /bays")]
    [InlineData("POST /services")]
    [InlineData("POST /workers")]
    [InlineData("POST /reservations/walk-in")]
    public async Task Creating_with_the_other_tenants_id_and_slug_creates_in_the_own_tenant(string key)
    {
        using var a = await SignedInAsync(Caller.Owner);
        using var b = await SignedInAsync(Caller.Owner);
        var endpoint = EndpointTable.Find(key);
        var targets = new Targets(a.Service.Id, a.Bay.Id, a.WorkerId, Guid.Empty, Guid.Empty);
        var body = JsonSerializer.SerializeToNode(endpoint.Body!(targets))!.AsObject();
        body["tenantId"] = b.Tenant.Id;
        body["tenantSlug"] = b.Tenant.Slug;
        var (aBefore, bBefore) = (await TenantSnapshot.TakeAsync(a), await TenantSnapshot.TakeAsync(b));

        var response = await a.Client.PostAsJsonAsync(
            $"{endpoint.Route}?tenantSlug={b.Tenant.Slug}&tenantId={b.Tenant.Id}", body, Ct);

        Assert.True(response.IsSuccessStatusCode, $"{key}: {(int)response.StatusCode}");
        Assert.Equal(bBefore, await TenantSnapshot.TakeAsync(b));
        Assert.NotEqual(aBefore, await TenantSnapshot.TakeAsync(a));
    }

    // ---- global filter, audit rows included ---------------------------------------

    [Fact]
    public async Task Tenant_scoped_db_context_sees_only_own_rows_of_every_scoped_entity()
    {
        using var a = await SignedInAsync(Caller.Terminal);
        using var b = await SignedInAsync(Caller.Terminal);
        foreach (var s in new[] { a, b })
        {
            await s.ReserveAsync();
            var wash = await s.StartedAsync();
            var extra = await s.Data.CreateServiceAsync(s.Tenant.Id, 15);
            Assert.Equal(HttpStatusCode.OK, (await s.AddExtraAsync(wash, extra.Id)).StatusCode);
            await s.Data.CreateLogoAsync(s.Tenant.Id);
            await s.ExecuteAsync(db => db.TenantOpeningHours.Add(
                new TenantOpeningHours { Id = Guid.NewGuid(), TenantId = s.Tenant.Id, Day = 1 }));
            await s.ExecuteAsync(db => db.CashCounts.Add(new CashCount
            {
                Id = Guid.NewGuid(), TenantId = s.Tenant.Id, Date = new DateOnly(2030, 1, 15), SavedAt = DateTime.UtcNow,
            }));
        }

        var connectionString = await a.QueryAsync(db => Task.FromResult(db.Database.GetConnectionString()));
        var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(connectionString).Options;
        await using var scoped = new AppDbContext(options, new FixedTenantContext(a.Tenant.Id));

        var unfiltered = scoped.Model.GetEntityTypes()
            .Where(t => typeof(ITenantScoped).IsAssignableFrom(t.ClrType) && t.GetDeclaredQueryFilters().Count == 0)
            .Select(t => t.ClrType.Name);
        Assert.Empty(unfiltered);

        // From the model: a new entity fails here until this test seeds a row of it.
        foreach (var type in TenantSnapshot.ScopedTypes(scoped))
        {
            var rows = await TenantSnapshot.RowsAsync(scoped, type, ignoreQueryFilters: false);

            Assert.True(rows.Count > 0, $"No {type.Name} row is visible: seed one for tenant A in this test.");
            Assert.True(rows.All(r => r.TenantId == a.Tenant.Id), $"{type.Name} rows of another tenant are visible.");
        }
    }

    // ---- public endpoints ----------------------------------------------------------

    [Fact]
    public async Task Public_endpoints_return_only_the_slugs_tenant_and_nobodys_personal_data()
    {
        using var a = await SignedInAsync(Caller.Terminal);
        using var b = await SignedInAsync(Caller.Terminal);
        foreach (var s in new[] { a, b })
        {
            await s.ReserveAsync();
            await s.StartedAsync();
        }

        var personal = await a.QueryAsync(async db =>
        {
            var tenants = new[] { a.Tenant.Id, b.Tenant.Id };
            var customers = await db.Customers.IgnoreQueryFilters()
                .Where(c => tenants.Contains(c.TenantId)).ToListAsync(Ct);
            var users = await db.Users.IgnoreQueryFilters()
                .Where(u => tenants.Contains(u.TenantId)).Select(u => u.Email).ToListAsync(Ct);
            return customers.SelectMany(c => new[] { c.Name, c.Phone }).Concat(users).Append("Marko").ToList();
        });
        var foreignIds = new[] { b.Tenant.Id, b.Bay.Id, b.Service.Id, b.WorkerId };
        using var client = fixture.Factory.CreateClient();

        foreach (var (url, ownId) in new[]
        {
            ($"/bays/public?tenantSlug={a.Tenant.Slug}", a.Bay.Id),
            ($"/services?tenantSlug={a.Tenant.Slug}", a.Service.Id),
            ($"/availability?tenantSlug={a.Tenant.Slug}&serviceId={a.Service.Id}&date={FutureDate}", a.Bay.Id),
            ($"/tenants/by-slug/{a.Tenant.Slug}", a.Tenant.Id),
        })
        {
            var response = await client.GetAsync(url, Ct);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await response.Content.ReadAsStringAsync(Ct);
            Assert.Contains(ownId.ToString(), body);
            Assert.All(foreignIds, id => Assert.DoesNotContain(id.ToString(), body));
            Assert.All(personal, value => Assert.DoesNotContain(value, body));
            Assert.DoesNotContain("email", body, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("customer", body, StringComparison.OrdinalIgnoreCase);
        }

        // The landing page list names every active wash (finding T1), and nothing more.
        var all = await client.GetFromJsonAsync<JsonElement>("/tenants", Ct);
        Assert.All(all.EnumerateArray(), t =>
            Assert.Equal(["id", "name", "slug"], t.EnumerateObject().Select(p => p.Name)));
    }

    [Fact]
    public async Task Availability_for_another_tenants_service_is_like_an_unknown_one()
    {
        using var a = await SignedInAsync(Caller.Terminal);
        using var b = await SignedInAsync(Caller.Terminal);
        using var client = fixture.Factory.CreateClient();

        var foreign = await client.GetAsync(
            $"/availability?tenantSlug={a.Tenant.Slug}&serviceId={b.Service.Id}&date={FutureDate}", Ct);
        var unknown = await client.GetAsync(
            $"/availability?tenantSlug={a.Tenant.Slug}&serviceId={Guid.NewGuid()}&date={FutureDate}", Ct);

        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);
        Assert.Equal(unknown.StatusCode, foreign.StatusCode);
        Assert.Equal(await unknown.Content.ReadAsStringAsync(Ct), await foreign.Content.ReadAsStringAsync(Ct));
    }

    // ---- helpers ------------------------------------------------------------------

    // A tenant whose client carries the token of the given caller.
    private async Task<WashScenario> SignedInAsync(Caller caller)
    {
        var scenario = await WashScenario.CreateAsync(fixture, role: caller == Caller.Worker ? "Worker" : "Owner");
        if (caller != Caller.Terminal) scenario.UseStaffToken();
        return scenario;
    }

    // A record in the state in which the endpoint would act on it. Washes are started
    // through the API with a PIN; the caller's token is put back afterwards.
    private static async Task<Guid> CreateTargetAsync(WashScenario s, ApiEndpoint endpoint)
    {
        switch (endpoint.Id)
        {
            case Resource.Service:
                return s.Service.Id;
            case Resource.Bay:
                return s.Bay.Id;
            case Resource.Reservation:
                // Today and already started: a worker may still cancel it or mark a no-show.
                var startsAt = await WashScenario.BelgradeTodayUtcAsync(0, 0);
                var reservation = await s.Data.CreateReservationAsync(
                    s.Tenant.Id, s.Bay.Id, s.Service.Id,
                    startsAt,
                    startsAt.AddMinutes(30),
                    ReservationStatus.Pending);
                return reservation.Id;
            default:
                var callers = s.Client.DefaultRequestHeaders.Authorization;
                await s.EnterPinAsync(s.WorkerId);
                var wash = await s.StartedAsync();
                if (endpoint.Route != "/washes/{id}/complete")
                    Assert.Equal(HttpStatusCode.OK, (await s.CompleteAsync(wash)).StatusCode);
                s.Client.DefaultRequestHeaders.Authorization = callers;
                return wash;
        }
    }

    // Adds what the list under `path` should show for this tenant and returns its id.
    private static async Task<Guid> SeedListAsync(WashScenario s, string path)
    {
        switch (path)
        {
            case "/bays":
                return s.Bay.Id;
            case "/services/manage":
                return s.Service.Id;
            case "/workers" or "/terminal/workers":
                return s.WorkerId;
            case "/reservations":
                return (await s.ReserveAsync()).Id;
            default:
                var callers = s.Client.DefaultRequestHeaders.Authorization;
                await s.EnterPinAsync(s.WorkerId);
                var wash = await s.StartedAsync();
                s.Client.DefaultRequestHeaders.Authorization = callers;
                return wash;
        }
    }

    // The body without traceId, which differs between any two requests.
    private static async Task<(HttpStatusCode Status, string Body)> SendAsync(
        HttpClient client, ApiEndpoint endpoint, Guid id, object? body)
    {
        using var request = new HttpRequestMessage(
            new HttpMethod(endpoint.Method), endpoint.Route.Replace("{id}", id.ToString()));
        if (endpoint.Method is "POST" or "PUT" or "PATCH")
        {
            // None of these bodies points at another record.
            var targets = new Targets(Guid.Empty, Guid.Empty, Guid.Empty, Guid.Empty, Guid.Empty);
            request.Content = JsonContent.Create<object>(body ?? endpoint.Body?.Invoke(targets) ?? new { });
        }

        using var response = await client.SendAsync(request, Ct);
        var text = await response.Content.ReadAsStringAsync(Ct);
        if (text.StartsWith('{'))
        {
            var json = JsonNode.Parse(text)!.AsObject();
            json.Remove("traceId");
            text = json.ToJsonString();
        }

        return (response.StatusCode, text);
    }

    private static string BelgradeToday() =>
        TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, TimeZoneInfo.FindSystemTimeZoneById("Europe/Belgrade"))
            .ToString("yyyy-MM-dd");
}
