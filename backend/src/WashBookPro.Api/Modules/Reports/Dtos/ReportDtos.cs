using WashBookPro.Api.Modules.Washes.Dtos;

namespace WashBookPro.Api.Modules.Reports.Dtos;

// All money is RSD.
public record DailyReportResponse(
    DateOnly Date,
    DailyTotals Totals,
    List<WorkerTotals> ByWorker,
    List<ServiceTotals> ByService,
    CashCountResponse? Cash,
    decimal SuggestedOpeningCashRsd,
    List<AttentionItem> Attention);

public record DailyTotals(
    int Count,
    decimal ListRsd,
    decimal RevenueRsd,
    decimal DiscountRsd,
    decimal CashRsd,
    decimal CardRsd,
    int InProgressCount,
    int VoidedCount);

public record WorkerTotals(NamedRef Worker, int Count, decimal RevenueRsd, decimal CashRsd, decimal CardRsd);

public record ServiceTotals(NamedRef Service, int Count, decimal ListRsd);

public record SaveCashCountRequest(
    decimal? OpeningCashRsd, decimal? CountedCashRsd, decimal? PosCardRsd, string? Note);

// Differences are counted minus expected: negative means money is missing.
public record CashCountResponse(
    decimal OpeningCashRsd,
    decimal CountedCashRsd,
    decimal? PosCardRsd,
    string? Note,
    DateTime SavedAt,
    decimal ExpectedCashRsd,
    decimal CashDifferenceRsd,
    decimal? CardDifferenceRsd);

public record AttentionItem(
    string Kind,
    DateTime At,
    Guid? WashId,
    Guid? ReservationId,
    string? PlateNumber,
    string? CustomerName,
    string? CustomerPhone,
    NamedRef? Worker,
    string Text);

public record AuditPageResponse(List<AuditItemResponse> Items, string? Next);

public record AuditItemResponse(
    Guid Id,
    DateTime At,
    string Action,
    bool Important,
    AuditActorResponse Actor,
    AuditSubjectResponse Subject,
    List<AuditChangeResponse> Changes,
    string? Reason);

// Kind: "worker", "owner" or "terminal" (the shared account without a PIN).
public record AuditActorResponse(string Kind, string? Name);

public record AuditSubjectResponse(string Type, Guid Id, string? Label);

// Old and New are stored values or the names they stand for.
public record AuditChangeResponse(string Field, object? Old, object? New);
