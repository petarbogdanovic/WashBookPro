using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Tenants.Entities;

namespace WashBookPro.Api.Modules.Tenants;

internal static class TenantLock
{
    // Serializes parallel saves of one tenant until the transaction ends. NO KEY: rows
    // that only reference the tenant can still be inserted meanwhile.
    public static async Task<Tenant?> LockTenantAsync(this AppDbContext db, Guid tenantId)
    {
        var tenants = await db.Tenants
            .FromSqlInterpolated($"""SELECT * FROM "Tenants" WHERE "Id" = {tenantId} FOR NO KEY UPDATE""")
            .ToListAsync();
        return tenants.SingleOrDefault();
    }
}
