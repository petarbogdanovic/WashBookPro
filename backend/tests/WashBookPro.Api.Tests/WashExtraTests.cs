using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;
using static WashBookPro.Api.Tests.Infrastructure.WashScenario;

namespace WashBookPro.Api.Tests;

// The reserved service is fixed, and services added to a wash (ADR-032).
[Collection(ApiCollection.Name)]
public sealed class WashExtraTests(PostgresFixture fixture)
{
    private const string ReservedServiceError = "Pranje iz rezervacije mora da ima rezervisanu uslugu.";
    private const string AlreadyOnWashError = "Ova usluga je već na pranju.";
    private const string IdTakenError = "Dodatna usluga sa ovim ID-jem već postoji.";
    private const string IdRequiredError = "ID dodatne usluge je obavezan.";
    private const string ServiceNotFoundError = "Usluga nije pronađena.";
    private const string AfterCompletionError = "Pranje je već naplaćeno, usluga ne može da se doda.";
    private const string AlreadyCompletedError = "Pranje je već naplaćeno sa drugim podacima.";
    private const string ReasonRequiredError = "Unesite razlog niže cene.";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private Task<WashScenario> ArrangeAsync(string role = "Worker") => CreateAsync(fixture, role: role);

    // ---- the reserved service -------------------------------------------------------

    [Fact]
    public async Task Another_service_than_the_reserved_one_is_409_and_nothing_is_written()
    {
        using var s = await ArrangeAsync();
        var reservation = await s.ReserveAsync();
        var other = await ServiceAsync(s, 500);
        var before = await TenantSnapshot.TakeAsync(s);

        foreach (var serviceId in new[] { other, Guid.NewGuid() })
        {
            var body = s.StartBody(reservationId: reservation.Id);
            body["serviceId"] = serviceId;
            await AssertErrorAsync(await s.StartAsync(body), HttpStatusCode.Conflict, ReservedServiceError);
        }

        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));
    }

    [Fact]
    public async Task A_reserved_service_deactivated_later_can_still_be_started_at_the_current_price()
    {
        using var s = await ArrangeAsync();
        var reservation = await s.ReserveTodayAsync();
        await SetServiceAsync(s, s.Service.Id, price: 1200, isActive: false);

        var walkIn = await s.StartAsync(s.StartBody());
        var id = await s.StartedAsync(reservation.Id);

        await AssertErrorAsync(walkIn, HttpStatusCode.NotFound, ServiceNotFoundError);
        var wash = Assert.Single(await s.WashesAsync());
        Assert.Equal((id, 1200m), (wash.Id, wash.ListPriceRsd));
    }

    // ---- adding ---------------------------------------------------------------------

    [Fact]
    public async Task An_added_service_raises_the_total_and_is_audited()
    {
        using var s = await ArrangeAsync();
        // Services.PriceRsd has no scale limit, the extra has two decimals.
        var wax = await ServiceAsync(s, 499.995m, "Vosak");
        var id = await s.StartedAsync();
        var extraId = Guid.NewGuid();

        var response = await s.AddExtraAsync(id, wax, extraId);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await JsonAsync(response);
        Assert.Equal(1500, body.GetProperty("listPriceRsd").GetDecimal());
        var extra = Assert.Single(Extras(body));
        Assert.Equal(["id", "service", "priceRsd", "addedBy", "addedAt"], extra.EnumerateObject().Select(p => p.Name));
        Assert.Equal(extraId, extra.GetProperty("id").GetGuid());
        Assert.Equal(wax, extra.GetProperty("service").GetProperty("id").GetGuid());
        Assert.Equal("Vosak", extra.GetProperty("service").GetProperty("name").GetString());
        Assert.Equal(500, extra.GetProperty("priceRsd").GetDecimal());
        Assert.Equal("Marko", extra.GetProperty("addedBy").GetProperty("name").GetString());
        Assert.EndsWith("Z", extra.GetProperty("addedAt").GetString());

        var row = Assert.Single(await s.AuditAsync(), a => a.Action == "wash.extra_added");
        Assert.Equal(("Wash", id, (Guid?)s.WorkerId), (row.EntityType, row.EntityId, row.ActorWorkerId));
        Assert.Equal(1000, Json(row.OldValue).GetProperty("listPriceRsd").GetDecimal());
        var added = Json(row.NewValue);
        Assert.Equal(extraId, added.GetProperty("extraId").GetGuid());
        Assert.Equal(wax, added.GetProperty("serviceId").GetGuid());
        Assert.Equal(500, added.GetProperty("priceRsd").GetDecimal());
        Assert.Equal(1500, added.GetProperty("listPriceRsd").GetDecimal());

        // The price is that of the moment it was added.
        await SetServiceAsync(s, wax, price: 9000, isActive: true);
        var listed = Assert.Single(await s.ListAsync(BelgradeToday()));
        Assert.Equal(1500, listed.GetProperty("listPriceRsd").GetDecimal());
        Assert.Equal(500, Assert.Single(Extras(listed)).GetProperty("priceRsd").GetDecimal());
    }

    [Fact]
    public async Task Extras_are_ordered_by_time()
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();
        var ids = new[] { Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid() };
        Assert.Empty(Extras(Assert.Single(await s.ListAsync(BelgradeToday()))));

        foreach (var extraId in ids)
        {
            var service = await ServiceAsync(s, 1000);
            Assert.Equal(HttpStatusCode.OK, (await s.AddExtraAsync(id, service, extraId)).StatusCode);
        }

        var listed = Assert.Single(await s.ListAsync(BelgradeToday()));
        Assert.Equal(4000, listed.GetProperty("listPriceRsd").GetDecimal());
        Assert.Equal(ids, Extras(listed).Select(e => e.GetProperty("id").GetGuid()));
    }

    [Fact]
    public async Task A_service_is_on_a_wash_only_once()
    {
        using var s = await ArrangeAsync();
        var wax = await ServiceAsync(s, 500);
        var polish = await ServiceAsync(s, 700);
        var id = await s.StartedAsync();
        await s.AddExtraAsync(id, wax);
        // Deactivated since, the base and the extra are still reported as already there.
        await SetServiceAsync(s, s.Service.Id, price: 1000, isActive: false);
        await SetServiceAsync(s, wax, price: 500, isActive: false);
        var before = await TenantSnapshot.TakeAsync(s);

        foreach (var serviceId in new[] { s.Service.Id, wax })
        {
            await AssertErrorAsync(await s.AddExtraAsync(id, serviceId), HttpStatusCode.Conflict, AlreadyOnWashError);
            await AssertErrorAsync(
                await CompleteWithAsync(s, id, 5000, Extra(Guid.NewGuid(), polish), Extra(Guid.NewGuid(), serviceId)),
                HttpStatusCode.Conflict, AlreadyOnWashError);
        }

        await AssertErrorAsync(
            await CompleteWithAsync(s, id, 5000, Extra(Guid.NewGuid(), polish), Extra(Guid.NewGuid(), polish)),
            HttpStatusCode.Conflict, AlreadyOnWashError);
        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));

        // Another wash can have it.
        await SetServiceAsync(s, s.Service.Id, price: 1000, isActive: true);
        var second = await s.StartedAsync();
        Assert.Equal(HttpStatusCode.OK, (await s.AddExtraAsync(second, polish)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await s.AddExtraAsync(id, polish)).StatusCode);
    }

    [Fact]
    public async Task Parallel_adds_of_one_service_with_different_ids_add_it_once()
    {
        using var s = await ArrangeAsync();
        var wax = await ServiceAsync(s, 500);
        var id = await s.StartedAsync();

        var responses = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => s.AddExtraAsync(id, wax)));

        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.OK);
        foreach (var refused in responses.Where(r => r.StatusCode != HttpStatusCode.OK))
            await AssertErrorAsync(refused, HttpStatusCode.Conflict, AlreadyOnWashError);
        Assert.Single(await ExtrasAsync(s));
        Assert.Equal(1500, Assert.Single(await s.WashesAsync()).ListPriceRsd);
        Assert.Single(await s.AuditAsync(), a => a.Action == "wash.extra_added");
    }

    [Fact]
    public async Task A_repeated_add_succeeds_once_even_after_the_wash_is_charged()
    {
        using var s = await ArrangeAsync();
        var wax = await ServiceAsync(s, 500);
        var id = await s.StartedAsync();
        var extraId = Guid.NewGuid();
        var first = await s.AddExtraAsync(id, wax, extraId);
        var before = await TenantSnapshot.TakeAsync(s);

        var repeat = await s.AddExtraAsync(id, wax, extraId);
        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));
        await SetServiceAsync(s, wax, price: 700, isActive: false);
        before = await TenantSnapshot.TakeAsync(s);
        var afterDeactivation = await s.AddExtraAsync(id, wax, extraId);

        Assert.Equal(HttpStatusCode.OK, repeat.StatusCode);
        Assert.Equal(await first.Content.ReadAsStringAsync(Ct), await repeat.Content.ReadAsStringAsync(Ct));
        Assert.Equal(HttpStatusCode.OK, afterDeactivation.StatusCode);
        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));

        Assert.Equal(HttpStatusCode.OK, (await s.CompleteAsync(id, priceRsd: 1500)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await s.AddExtraAsync(id, wax, extraId)).StatusCode);
        Assert.Single(await ExtrasAsync(s));
    }

    [Fact]
    public async Task A_used_id_with_other_content_is_409()
    {
        using var s = await ArrangeAsync();
        using var other = await ArrangeAsync();
        var wax = await ServiceAsync(s, 500);
        var polish = await ServiceAsync(s, 700);
        var first = await s.StartedAsync();
        var second = await s.StartedAsync();
        var mine = Guid.NewGuid();
        await s.AddExtraAsync(first, wax, mine);
        var foreign = Guid.NewGuid();
        var foreignWash = await other.StartedAsync();
        var theirs = await ServiceAsync(other, 500);
        Assert.Equal(HttpStatusCode.OK, (await other.AddExtraAsync(foreignWash, theirs, foreign)).StatusCode);
        var (before, otherBefore) = (await TenantSnapshot.TakeAsync(s), await TenantSnapshot.TakeAsync(other));

        foreach (var response in new[]
        {
            await s.AddExtraAsync(first, s.Service.Id, mine),
            await s.AddExtraAsync(second, wax, mine),
            await s.AddExtraAsync(first, polish, foreign),
            // Charged above any total, so no price reason is asked for first.
            await CompleteWithAsync(s, second, 5000, Extra(mine, wax)),
            await CompleteWithAsync(s, first, 5000, Extra(foreign, polish)),
        })
        {
            Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
            var body = await JsonAsync(response);
            Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
            Assert.Equal(IdTakenError, body.GetProperty("error").GetString());
        }

        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));
        Assert.Equal(otherBefore, await TenantSnapshot.TakeAsync(other));
    }

    [Fact]
    public async Task Refused_adds_write_nothing()
    {
        using var s = await ArrangeAsync();
        using var other = await ArrangeAsync();
        var inactive = await s.Data.CreateServiceAsync(s.Tenant.Id, 30, isActive: false);
        var wax = await ServiceAsync(s, 500);
        var open = await s.StartedAsync();
        var charged = await s.StartedAsync();
        await s.CompleteAsync(charged);
        var voided = await s.StartedAsync();
        await s.ExecuteAsync(db =>
        {
            var wash = db.Washes.IgnoreQueryFilters().Single(w => w.Id == voided);
            wash.VoidedAt = DateTime.UtcNow;
            wash.VoidReason = "Greška";
        });
        var foreignWash = await other.StartedAsync();
        var before = await TenantSnapshot.TakeAsync(s);
        var otherBefore = await TenantSnapshot.TakeAsync(other);

        await AssertErrorAsync(await s.AddExtraAsync(charged, s.Service.Id), HttpStatusCode.Conflict, AfterCompletionError);
        await AssertErrorAsync(await s.AddExtraAsync(voided, s.Service.Id), HttpStatusCode.Conflict, "Pranje je stornirano.");
        foreach (var washId in new[] { Guid.NewGuid(), foreignWash })
            await AssertErrorAsync(await s.AddExtraAsync(washId, s.Service.Id), HttpStatusCode.NotFound, "Pranje nije pronađeno.");
        foreach (var serviceId in new[] { inactive.Id, other.Service.Id, Guid.NewGuid() })
        {
            await AssertErrorAsync(await s.AddExtraAsync(open, serviceId), HttpStatusCode.NotFound, ServiceNotFoundError);
            await AssertErrorAsync(
                await CompleteWithAsync(s, open, 3000, Extra(Guid.NewGuid(), wax), Extra(Guid.NewGuid(), serviceId)),
                HttpStatusCode.NotFound, ServiceNotFoundError);
        }

        await AssertErrorAsync(
            await s.AddExtraAsync(open, s.Service.Id, Guid.Empty), HttpStatusCode.BadRequest, IdRequiredError);

        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));
        Assert.Equal(otherBefore, await TenantSnapshot.TakeAsync(other));
    }

    [Theory]
    [InlineData("Worker")]
    [InlineData("Owner")]
    public async Task Adding_needs_the_pin_of_an_active_worker(string role)
    {
        using var s = await ArrangeAsync(role);
        var id = await s.StartedAsync();
        var before = await TenantSnapshot.TakeAsync(s);

        s.UseStaffToken();
        await AssertErrorAsync(
            await s.AddExtraAsync(id, s.Service.Id), HttpStatusCode.Forbidden, "Potreban je PIN radnika.");
        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));

        await s.EnterPinAsync(s.WorkerId);
        await s.ExecuteAsync(db => db.Workers.IgnoreQueryFilters().Single(w => w.Id == s.WorkerId).IsActive = false);
        await AssertErrorAsync(
            await s.AddExtraAsync(id, s.Service.Id), HttpStatusCode.Forbidden, "Radnik više nije aktivan.");
        Assert.Empty(await ExtrasAsync(s));
    }

    // ---- parallel requests ----------------------------------------------------------

    [Fact]
    public async Task Parallel_adds_all_count_and_parallel_repeats_count_once()
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();
        var repeated = Guid.NewGuid();
        var services = await ServicesAsync(s, 6);

        var responses = await Task.WhenAll(Enumerable.Range(0, 10)
            .Select(i => i < 5
                ? s.AddExtraAsync(id, services[0], repeated)
                : s.AddExtraAsync(id, services[i - 4])));

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.Equal(6, (await ExtrasAsync(s)).Count);
        Assert.Equal(7000, Assert.Single(await s.WashesAsync()).ListPriceRsd);
        var totals = (await s.AuditAsync())
            .Where(a => a.Action == "wash.extra_added")
            .Select(a => Json(a.NewValue).GetProperty("listPriceRsd").GetDecimal())
            .Order();
        Assert.Equal([2000m, 3000m, 4000m, 5000m, 6000m, 7000m], totals);
    }

    [Fact]
    public async Task An_add_racing_a_completion_is_either_in_the_total_or_refused()
    {
        using var s = await ArrangeAsync();
        var wax = await ServiceAsync(s, 1000);

        for (var i = 0; i < 5; i++)
        {
            var id = await s.StartedAsync();

            var add = s.AddExtraAsync(id, wax);
            var complete = s.CompleteAsync(id, priceRsd: 1000, priceReason: "Popust");
            await Task.WhenAll(add, complete);

            Assert.Equal(HttpStatusCode.OK, (await complete).StatusCode);
            var added = (await add).StatusCode == HttpStatusCode.OK;
            if (!added) await AssertErrorAsync(await add, HttpStatusCode.Conflict, AfterCompletionError);
            var wash = (await s.WashesAsync()).Single(w => w.Id == id);
            Assert.Equal(added ? 2000 : 1000, wash.ListPriceRsd);
            Assert.Equal(added ? "Popust" : null, wash.PriceReason);
            Assert.Equal(added ? 1 : 0, (await ExtrasAsync(s)).Count(e => e.WashId == id));
        }
    }

    // ---- adding while charging ------------------------------------------------------

    [Fact]
    public async Task Completion_adds_the_extras_and_charges_in_one_step()
    {
        using var s = await ArrangeAsync();
        var wax = await ServiceAsync(s, 500);
        var polish = await ServiceAsync(s, 500);
        var other = await ServiceAsync(s, 500);
        var reservation = await s.ReserveTodayAsync();
        var id = await s.StartedAsync(reservation.Id);
        var (a, b) = (Extra(Guid.NewGuid(), wax), Extra(Guid.NewGuid(), polish));

        // An extra sent twice in one request counts once.
        var response = await CompleteWithAsync(s, id, 2000, a, b, a);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await JsonAsync(response);
        Assert.Equal(1, body.GetProperty("status").GetInt32());
        Assert.Equal(2000, body.GetProperty("listPriceRsd").GetDecimal());
        Assert.Equal(JsonValueKind.Null, body.GetProperty("priceReason").ValueKind);
        Assert.Equal(2, Extras(body).Count);
        Assert.Equal(ReservationStatus.Completed, await s.StatusOfAsync(reservation));
        var audit = await s.AuditAsync();
        Assert.Equal(2, audit.Count(r => r.Action == "wash.extra_added"));
        Assert.Single(audit, r => r.Action == "wash.completed");

        // Repeats, with the extras, with some of them, or as an old client sends it.
        var before = await TenantSnapshot.TakeAsync(s);
        foreach (var repeat in new[]
        {
            await CompleteWithAsync(s, id, 2000, a, b, a),
            await CompleteWithAsync(s, id, 2000, b),
            await s.CompleteAsync(id, priceRsd: 2000),
        })
        {
            Assert.Equal(HttpStatusCode.OK, repeat.StatusCode);
        }

        await AssertErrorAsync(
            await CompleteWithAsync(s, id, 2000, a, b, Extra(Guid.NewGuid(), other)),
            HttpStatusCode.Conflict, AlreadyCompletedError);
        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));
    }

    [Fact]
    public async Task An_extra_already_added_counts_once_at_completion()
    {
        using var s = await ArrangeAsync();
        var wax = await ServiceAsync(s, 500);
        var id = await s.StartedAsync();
        var extraId = Guid.NewGuid();
        await s.AddExtraAsync(id, wax, extraId);
        // Deactivating it later does not undo or block what is already on the wash.
        await SetServiceAsync(s, wax, price: 500, isActive: false);

        var response = await CompleteWithAsync(s, id, 1500, Extra(extraId, wax));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(1500, (await JsonAsync(response)).GetProperty("listPriceRsd").GetDecimal());
        Assert.Single(await ExtrasAsync(s));
        Assert.Single(await s.AuditAsync(), r => r.Action == "wash.extra_added");
    }

    [Fact]
    public async Task A_price_below_the_new_total_needs_a_reason_and_without_it_no_extra_stays()
    {
        using var s = await ArrangeAsync();
        var wax = await ServiceAsync(s, 500);
        var id = await s.StartedAsync();
        var extra = Extra(Guid.NewGuid(), wax);
        var before = await TenantSnapshot.TakeAsync(s);

        // The base price is not below the old total, but it is below the new one.
        await AssertErrorAsync(
            await CompleteWithAsync(s, id, 1000, extra), HttpStatusCode.BadRequest, ReasonRequiredError);
        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));

        var response = await CompleteWithAsync(s, id, 1000, "Popust", extra);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var wash = Assert.Single(await s.WashesAsync());
        Assert.Equal((1500m, 1000m, "Popust"), (wash.ListPriceRsd, wash.PriceRsd!.Value, wash.PriceReason));
    }

    [Fact]
    public async Task Completion_takes_at_most_ten_well_formed_extras()
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();
        var services = await ServicesAsync(s, 11);
        var eleven = services.Select(x => Extra(Guid.NewGuid(), x)).ToArray();
        var sameId = Guid.NewGuid();
        var wax = services[0];
        var before = await TenantSnapshot.TakeAsync(s);

        await AssertErrorAsync(
            await CompleteWithAsync(s, id, 20000, eleven),
            HttpStatusCode.BadRequest, "Uz naplatu može da se doda najviše 10 usluga.");
        await AssertErrorAsync(
            await CompleteWithAsync(s, id, 20000, Extra(Guid.Empty, wax)), HttpStatusCode.BadRequest, IdRequiredError);
        await AssertErrorAsync(
            await CompleteWithAsync(s, id, 20000, [null]), HttpStatusCode.BadRequest, IdRequiredError);
        await AssertErrorAsync(
            await CompleteWithAsync(s, id, 20000, Extra(sameId, wax), Extra(sameId, services[1])),
            HttpStatusCode.Conflict, IdTakenError);
        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));

        var response = await CompleteWithAsync(s, id, 11000, eleven[..10]);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(10, Extras(await JsonAsync(response)).Count);
    }

    [Fact]
    public async Task Parallel_identical_completions_with_extras_add_them_once()
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();
        var extra = Extra(Guid.NewGuid(), await ServiceAsync(s, 1000));

        var responses = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => CompleteWithAsync(s, id, 2000, extra)));

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.Single(await ExtrasAsync(s));
        Assert.Equal(2000, Assert.Single(await s.WashesAsync()).ListPriceRsd);
        Assert.Equal(3, (await s.AuditAsync()).Count);
    }

    [Fact]
    public async Task A_correction_compares_with_the_total()
    {
        using var s = await ArrangeAsync();
        var id = await s.StartedAsync();
        await CompleteWithAsync(s, id, 2000, Extra(Guid.NewGuid(), await ServiceAsync(s, 1000)));

        var response = await s.Client.PatchAsJsonAsync(
            $"/washes/{id}", new { paymentMethod = 0, priceRsd = 1500, reason = "Odustao od dodatka" }, Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await JsonAsync(response);
        Assert.Equal("Odustao od dodatka", body.GetProperty("priceReason").GetString());
        Assert.Single(Extras(body));
    }

    // ---- helpers --------------------------------------------------------------------

    private static object Extra(Guid id, Guid serviceId) => new { id, serviceId };

    private static Task<HttpResponseMessage> CompleteWithAsync(
        WashScenario s, Guid washId, decimal priceRsd, params object?[] extras) =>
        CompleteWithAsync(s, washId, priceRsd, null, extras);

    private static Task<HttpResponseMessage> CompleteWithAsync(
        WashScenario s, Guid washId, decimal priceRsd, string? priceReason, params object?[] extras) =>
        s.Client.PostAsJsonAsync(
            $"/washes/{washId}/complete", new { paymentMethod = 0, priceRsd, priceReason, extras }, Ct);

    private static async Task<Guid> ServiceAsync(WashScenario s, decimal price, string name = "Dodatak")
    {
        var service = await s.Data.CreateServiceAsync(s.Tenant.Id, 15);
        await s.ExecuteAsync(db =>
        {
            var stored = db.Services.IgnoreQueryFilters().Single(x => x.Id == service.Id);
            stored.Name = name;
            stored.PriceRsd = price;
        });
        return service.Id;
    }

    // Services of 1000 RSD each.
    private static async Task<List<Guid>> ServicesAsync(WashScenario s, int count)
    {
        var ids = new List<Guid>();
        for (var i = 0; i < count; i++) ids.Add(await ServiceAsync(s, 1000));
        return ids;
    }

    private static Task SetServiceAsync(WashScenario s, Guid serviceId, decimal price, bool isActive) =>
        s.ExecuteAsync(db =>
        {
            var service = db.Services.IgnoreQueryFilters().Single(x => x.Id == serviceId);
            service.PriceRsd = price;
            service.IsActive = isActive;
        });

    private static Task<List<WashExtra>> ExtrasAsync(WashScenario s) => s.QueryAsync(db =>
        db.WashExtras.IgnoreQueryFilters().Where(e => e.TenantId == s.Tenant.Id).ToListAsync(Ct));

    private static List<JsonElement> Extras(JsonElement wash) => wash.GetProperty("extras").EnumerateArray().ToList();

    private static JsonElement Json(string? value) => JsonDocument.Parse(value!).RootElement;

    private static string BelgradeToday() =>
        TimeZoneInfo.ConvertTimeBySystemTimeZoneId(DateTime.UtcNow, "Europe/Belgrade").ToString("yyyy-MM-dd");
}
