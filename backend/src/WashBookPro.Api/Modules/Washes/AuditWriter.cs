using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Serialization;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Modules.Workers;

namespace WashBookPro.Api.Modules.Washes;

public interface IAuditWriter
{
    // Only adds the row to the request's DbContext: the caller's SaveChanges commits
    // it together with the change it describes. `asAccount` leaves out the worker of
    // the token, for what the signed-in account did and no worker can be blamed for.
    void Add(string entityType, Guid entityId, string action, object? oldValue, object? newValue, string? reason = null,
        bool asAccount = false);
}

public class AuditWriter(
    AppDbContext db,
    ITenantContext tenantContext,
    IWorkerContext workerContext,
    IHttpContextAccessor httpContextAccessor,
    TimeProvider timeProvider) : IAuditWriter
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public void Add(string entityType, Guid entityId, string action, object? oldValue, object? newValue, string? reason = null,
        bool asAccount = false)
    {
        var tenantId = tenantContext.TenantId
            ?? throw new InvalidOperationException("An audit row needs a tenant.");

        // The JWT handler's inbound claim mapping renames "sub" to NameIdentifier.
        var sub = httpContextAccessor.HttpContext?.User.FindFirstValue(ClaimTypes.NameIdentifier);

        db.AuditLogs.Add(new AuditLog
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            EntityType = entityType,
            EntityId = entityId,
            Action = action,
            ActorWorkerId = asAccount ? null : workerContext.WorkerId,
            ActorUserId = Guid.TryParse(sub, out var userId) ? userId : null,
            At = timeProvider.GetUtcNow().UtcDateTime,
            OldValue = oldValue is null ? null : JsonSerializer.Serialize(oldValue, JsonOptions),
            NewValue = newValue is null ? null : JsonSerializer.Serialize(newValue, JsonOptions),
            Reason = reason,
        });
    }
}
