using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Workers.Entities;

namespace WashBookPro.Api.Modules.Washes.Entities;

// A service added to a wash on top of the one it started with (ADR-032). Keeps the price
// of that moment, and is never changed or deleted. Wash.ListPriceRsd includes it.
public class WashExtra : ITenantScoped
{
    public Guid Id { get; set; }
    public Guid TenantId { get; set; }
    public Guid WashId { get; set; }
    public Guid ServiceId { get; set; }
    public decimal PriceRsd { get; set; }
    public Guid AddedByWorkerId { get; set; }
    public DateTime AddedAt { get; set; }

    public Service Service { get; set; } = null!;
    public Worker AddedBy { get; set; } = null!;
}
