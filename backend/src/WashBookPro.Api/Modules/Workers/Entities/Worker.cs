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
    // Wrong PINs that a correct one does not clear (ADR-032), and when the last one was.
    public int TotalFailedPinAttempts { get; set; }
    public DateTimeOffset? LastFailedPinAt { get; set; }
    // End of the last lockout; it stays after the lockout is over.
    public DateTimeOffset? LockedUntil { get; set; }
    // Lockouts in a row (ADR-032). Time alone does not clear it.
    public int LockoutCount { get; set; }
    public DateTimeOffset CreatedAt { get; set; }

    public bool IsLockedAt(DateTimeOffset now) => LockedUntil > now;
}
