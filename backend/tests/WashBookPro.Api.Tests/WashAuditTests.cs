using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// The audit log of washes (ADR-032): one row per change, none for a rejected one,
// and no personal data.
[Collection(ApiCollection.Name)]
public sealed class WashAuditTests(PostgresFixture fixture)
{
    [Fact]
    public async Task Walk_in_start_and_completion_write_one_row_each()
    {
        using var s = await WashScenario.CreateAsync(fixture);
        var finisher = await s.CreateWorkerAsync("Ana");

        var id = await s.StartedAsync();

        var started = Assert.Single(await s.AuditAsync());
        AssertRow(started, s, "Wash", id, "wash.started", s.WorkerId);
        Assert.Null(started.OldValue);
        Assert.Null(started.Reason);
        var wash = Assert.Single(await s.WashesAsync());
        var value = Json(started.NewValue);
        Assert.Equal(
            ["bayId", "listPriceRsd", "plateNumber", "serviceId", "startedAt", "startedByWorkerId"],
            Names(value));
        Assert.Equal(s.Bay.Id, value.GetProperty("bayId").GetGuid());
        Assert.Equal(s.Service.Id, value.GetProperty("serviceId").GetGuid());
        Assert.Equal("NS123AB", value.GetProperty("plateNumber").GetString());
        Assert.Equal(s.WorkerId, value.GetProperty("startedByWorkerId").GetGuid());
        Assert.Equal(wash.StartedAt, value.GetProperty("startedAt").GetDateTime());
        Assert.Equal(1000, value.GetProperty("listPriceRsd").GetDecimal());

        await s.EnterPinAsync(finisher);
        Assert.Equal(HttpStatusCode.OK, (await s.CompleteAsync(id, 1, 700, "Popust")).StatusCode);

        var rows = await s.AuditAsync();
        Assert.Equal(2, rows.Count);
        var completed = rows[1];
        AssertRow(completed, s, "Wash", id, "wash.completed", finisher);
        Assert.Equal("Popust", completed.Reason);
        Assert.Equal(["status"], Names(Json(completed.OldValue)));
        Assert.Equal(0, Json(completed.OldValue).GetProperty("status").GetInt32());
        var after = Json(completed.NewValue);
        Assert.Equal(
            ["completedAt", "completedByWorkerId", "paymentMethod", "priceReason", "priceRsd", "status"],
            Names(after));
        Assert.Equal(1, after.GetProperty("status").GetInt32());
        Assert.Equal(1, after.GetProperty("paymentMethod").GetInt32());
        Assert.Equal(700, after.GetProperty("priceRsd").GetDecimal());
        Assert.Equal("Popust", after.GetProperty("priceReason").GetString());
        Assert.Equal(finisher, after.GetProperty("completedByWorkerId").GetGuid());
        Assert.Equal(
            Assert.Single(await s.WashesAsync()).CompletedAt, after.GetProperty("completedAt").GetDateTime());
    }

    // Services.PriceRsd has no scale limit, the wash column has two decimals.
    [Fact]
    public async Task Audited_list_price_equals_the_stored_one()
    {
        using var s = await WashScenario.CreateAsync(fixture);
        await s.ExecuteAsync(db =>
        {
            var service = db.Services.IgnoreQueryFilters().Single(x => x.Id == s.Service.Id);
            service.PriceRsd = 999.995m;
        });

        await s.StartedAsync();

        var stored = Assert.Single(await s.WashesAsync()).ListPriceRsd;
        Assert.Equal(1000.00m, stored);
        Assert.Equal(
            stored, Json(Assert.Single(await s.AuditAsync()).NewValue).GetProperty("listPriceRsd").GetDecimal());
    }

    [Fact]
    public async Task Reservation_changes_are_audited_with_old_and_new_status()
    {
        using var s = await WashScenario.CreateAsync(fixture, role: "Owner");
        var reservation = await s.ReserveTodayAsync();

        var id = await s.StartedAsync(reservation.Id);
        await s.CompleteAsync(id);

        var rows = await s.AuditAsync();
        Assert.Equal(4, rows.Count);
        Assert.Single(rows, r => r.Action == "wash.started"
            && Json(r.NewValue).GetProperty("reservationId").GetGuid() == reservation.Id);
        Assert.Single(rows, r => r.Action == "wash.completed");
        var changes = rows.Where(r => r.Action == "reservation.status").ToList();
        Assert.Equal(2, changes.Count);
        Assert.All(changes, r => AssertRow(r, s, "Reservation", reservation.Id, "reservation.status", s.WorkerId));
        Assert.Equal(
            [
                ((int)ReservationStatus.Confirmed, (int)ReservationStatus.InProgress),
                ((int)ReservationStatus.InProgress, (int)ReservationStatus.Completed),
            ],
            changes.Select(r => (
                Json(r.OldValue).GetProperty("status").GetInt32(),
                Json(r.NewValue).GetProperty("status").GetInt32())));
    }

    [Fact]
    public async Task Rejected_changes_write_no_row()
    {
        using var s = await WashScenario.CreateAsync(fixture);
        var cancelled = await s.ReserveAsync(ReservationStatus.Cancelled);
        var id = await s.StartedAsync();

        var unknownBay = s.StartBody();
        unknownBay["bayId"] = Guid.NewGuid();
        var rejected = new List<HttpResponseMessage>
        {
            await s.StartAsync(unknownBay),
            await s.StartAsync(s.StartBody(plate: "?")),
            await s.StartAsync(s.StartBody(reservationId: cancelled.Id)),
            await s.StartAsync(s.StartBody(id, plate: "BG999ZZ")),
            await s.CompleteAsync(id, paymentMethod: null),
            await s.CompleteAsync(id, priceRsd: 1),
            await s.CompleteAsync(Guid.NewGuid()),
        };
        s.UseStaffToken();
        rejected.Add(await s.StartAsync(s.StartBody()));
        rejected.Add(await s.CompleteAsync(id));

        Assert.All(rejected, r => Assert.False(r.IsSuccessStatusCode));
        Assert.Equal("wash.started", Assert.Single(await s.AuditAsync()).Action);
    }

    [Fact]
    public async Task Audit_rows_hold_no_customer_data()
    {
        using var s = await WashScenario.CreateAsync(fixture);
        var reservation = await s.ReserveTodayAsync();
        await s.ExecuteAsync(db =>
        {
            var customer = db.Customers.IgnoreQueryFilters().Single(c => c.Id == reservation.CustomerId);
            customer.Name = "Petar Petrović";
            customer.Phone = "0641234567";
            customer.Email = "petar@primer.rs";
        });

        var id = await s.StartedAsync(reservation.Id);
        await s.CompleteAsync(id);

        var rows = await s.AuditAsync();
        Assert.Equal(4, rows.Count);
        var text = string.Join('\n', rows.Select(r =>
            $"{r.EntityType} {r.Action} {r.OldValue} {r.NewValue} {r.Reason}"));
        foreach (var secret in new[] { "Petar", "0641234567", "primer.rs", "customer", "phone", "email" })
            Assert.DoesNotContain(secret, text, StringComparison.OrdinalIgnoreCase);
    }

    private static void AssertRow(
        AuditLog row, WashScenario s, string entityType, Guid entityId, string action, Guid workerId)
    {
        Assert.Equal(s.Tenant.Id, row.TenantId);
        Assert.Equal(entityType, row.EntityType);
        Assert.Equal(entityId, row.EntityId);
        Assert.Equal(action, row.Action);
        Assert.Equal(workerId, row.ActorWorkerId);
        Assert.Equal(s.UserId, row.ActorUserId);
        Assert.InRange(DateTime.UtcNow - row.At, TimeSpan.Zero, TimeSpan.FromMinutes(1));
    }

    private static JsonElement Json(string? value) => JsonDocument.Parse(value!).RootElement;

    // jsonb does not keep the key order.
    private static IEnumerable<string> Names(JsonElement value) =>
        value.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal).ToList();
}
