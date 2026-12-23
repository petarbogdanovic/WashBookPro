using WashBookPro.Api.Common.Persistence;

namespace WashBookPro.Api.Modules.Reports.Entities;

// What the owner counted for one Belgrade day. One row per day: saving again replaces it,
// and the old values stay in the audit log. The expected amount is not stored, it is
// computed from the washes, so a later correction changes the difference.
public class CashCount : ITenantScoped
{
    public const int NoteMaxLength = 500;

    public Guid Id { get; set; }
    public Guid TenantId { get; set; }
    public DateOnly Date { get; set; }
    public decimal OpeningCashRsd { get; set; }
    public decimal CountedCashRsd { get; set; }
    public decimal? PosCardRsd { get; set; }
    public string? Note { get; set; }
    public DateTime SavedAt { get; set; }
    public Guid SavedByUserId { get; set; }
}
