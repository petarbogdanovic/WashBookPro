using WashBookPro.Api.Common.Persistence;

namespace WashBookPro.Api.Modules.Workers.Entities;

// A person working at the car wash (ADR-032). Not a User: no email, no password,
// identified on the shared tablet by a 4-digit PIN.
public class Worker : ITenantScoped
{
    public const int NameMaxLength = 60;

    public Guid Id { get; set; }
    public Guid TenantId { get; set; }
    public string Name { get; set; } = string.Empty;
    public string PinHash { get; set; } = string.Empty;
    public bool IsActive { get; set; } = true;
    public int FailedPinAttempts { get; set; }
    public DateTimeOffset? LockedUntil { get; set; }
    public DateTimeOffset CreatedAt { get; set; }

    public bool IsLockedAt(DateTimeOffset now) => LockedUntil > now;
}
