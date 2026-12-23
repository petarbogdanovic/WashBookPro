using WashBookPro.Api.Common.Persistence;

namespace WashBookPro.Api.Modules.Tenants.Entities;

// The hours of one weekday, in Belgrade wall-clock time. Both times null means closed.
public class TenantOpeningHours : ITenantScoped
{
    public Guid Id { get; set; }
    public Guid TenantId { get; set; }
    // 1 = Monday ... 7 = Sunday.
    public int Day { get; set; }
    public TimeOnly? OpensAt { get; set; }
    public TimeOnly? ClosesAt { get; set; }
}
