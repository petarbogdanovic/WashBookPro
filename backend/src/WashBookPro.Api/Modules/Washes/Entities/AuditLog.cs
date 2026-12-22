using WashBookPro.Api.Common.Persistence;

namespace WashBookPro.Api.Modules.Washes.Entities;

// Who changed what (ADR-032). Append only: the API never updates or deletes a row.
// No phone, email or customer name in any column.
public class AuditLog : ITenantScoped
{
    public Guid Id { get; set; }
    public Guid TenantId { get; set; }
    public string EntityType { get; set; } = string.Empty;
    public Guid EntityId { get; set; }
    public string Action { get; set; } = string.Empty;
    public Guid? ActorWorkerId { get; set; }
    public Guid? ActorUserId { get; set; }
    public DateTime At { get; set; }
    public string? OldValue { get; set; }
    public string? NewValue { get; set; }
    public string? Reason { get; set; }
}
