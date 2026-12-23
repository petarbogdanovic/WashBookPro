using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Workers.Entities;

namespace WashBookPro.Api.Modules.Washes.Entities;

// A wash that actually happened (ADR-032); Reservation stays the plan. Never deleted:
// a mistake is voided. The id is created by the client, so a repeated request does not
// create a second wash.
public class Wash : ITenantScoped
{
    public const int PlateMinLength = 2;
    public const int PlateMaxLength = 16;
    public const int ReasonMaxLength = 200;

    public Guid Id { get; set; }
    public Guid TenantId { get; set; }
    public Guid? ReservationId { get; set; }
    public Guid BayId { get; set; }
    public Guid ServiceId { get; set; }
    public string PlateNumber { get; set; } = string.Empty;
    public Guid StartedByWorkerId { get; set; }
    public DateTime StartedAt { get; set; }
    public Guid? CompletedByWorkerId { get; set; }
    public DateTime? CompletedAt { get; set; }
    public decimal ListPriceRsd { get; set; }
    public decimal? PriceRsd { get; set; }
    public string? PriceReason { get; set; }
    public PaymentMethod? PaymentMethod { get; set; }
    public DateTime? VoidedAt { get; set; }
    public string? VoidReason { get; set; }
    public Guid? VoidedByWorkerId { get; set; }
    public Guid? VoidedByUserId { get; set; }

    public Bay Bay { get; set; } = null!;
    public Service Service { get; set; } = null!;
    public Worker StartedBy { get; set; } = null!;
    public Worker? CompletedBy { get; set; }
    public List<WashExtra> Extras { get; set; } = [];
}
