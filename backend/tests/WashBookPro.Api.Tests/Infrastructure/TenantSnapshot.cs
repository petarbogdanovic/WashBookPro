using System.Reflection;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Common.Persistence;

namespace WashBookPro.Api.Tests.Infrastructure;

// Every column of every row a tenant owns, as text. Two equal snapshots mean that
// nothing was added, removed or changed in between, audit rows included. The tables
// come from the model, so a new tenant-owned entity is covered without a change here.
public static class TenantSnapshot
{
    public static Task<string> TakeAsync(WashScenario scenario) => TakeAsync(scenario, scenario.Tenant.Id);

    public static Task<string> TakeAsync(WashScenario scenario, Guid tenantId) => scenario.QueryAsync(async db =>
    {
        var ct = Xunit.TestContext.Current.CancellationToken;
        var tenant = await db.Tenants.AsNoTracking().SingleAsync(t => t.Id == tenantId, ct);
        var snapshot = new List<string> { JsonSerializer.Serialize(tenant) };

        foreach (var type in ScopedTypes(db))
        {
            var rows = await RowsAsync(db, type, ignoreQueryFilters: true);
            var own = rows.Where(r => r.TenantId == tenantId)
                .Select(r => JsonSerializer.Serialize(r, type))
                .Order(StringComparer.Ordinal);
            snapshot.Add(type.Name + ": " + string.Join(",", own));
        }

        return string.Join("\n", snapshot);
    });

    public static IReadOnlyList<Type> ScopedTypes(AppDbContext db) => db.Model.GetEntityTypes()
        .Select(t => t.ClrType)
        .Where(t => typeof(ITenantScoped).IsAssignableFrom(t))
        .OrderBy(t => t.Name)
        .ToList();

    // All rows of one entity type, with or without the context's tenant filter.
    public static Task<List<ITenantScoped>> RowsAsync(AppDbContext db, Type type, bool ignoreQueryFilters) =>
        (Task<List<ITenantScoped>>)typeof(TenantSnapshot)
            .GetMethod(nameof(SetRowsAsync), BindingFlags.NonPublic | BindingFlags.Static)!
            .MakeGenericMethod(type)
            .Invoke(null, [db, ignoreQueryFilters])!;

    private static async Task<List<ITenantScoped>> SetRowsAsync<T>(AppDbContext db, bool ignoreQueryFilters)
        where T : class, ITenantScoped
    {
        // No tracking: no navigation fix-up, so the rows serialize as plain columns.
        var query = db.Set<T>().AsNoTracking();
        if (ignoreQueryFilters) query = query.IgnoreQueryFilters();
        return [.. await query.ToListAsync(Xunit.TestContext.Current.CancellationToken)];
    }
}
