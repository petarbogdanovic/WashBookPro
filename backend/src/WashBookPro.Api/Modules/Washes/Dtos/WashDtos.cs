using WashBookPro.Api.Modules.Washes.Entities;

namespace WashBookPro.Api.Modules.Washes.Dtos;

// Nullable where a missing value needs its own { error } answer. No worker id:
// the worker always comes from the token.
public record StartWashRequest(Guid Id, Guid? ReservationId, Guid BayId, Guid ServiceId, string? PlateNumber);

public record CompleteWashRequest(
    PaymentMethod? PaymentMethod, decimal? PriceRsd, string? PriceReason,
    IReadOnlyList<WashExtraRequest?>? Extras = null);

// The id is created by the client, so a repeated request adds the service once.
public record WashExtraRequest(Guid Id, Guid ServiceId);

public record WashExtraResponse(Guid Id, NamedRef Service, decimal PriceRsd, NamedRef AddedBy, DateTime AddedAt);

public record VoidWashRequest(string? Reason);

public record CorrectWashRequest(PaymentMethod? PaymentMethod, decimal? PriceRsd, string? Reason);

public record NamedRef(Guid Id, string Name);

// By is null when the owner corrected the wash from the dashboard.
public record LastCorrection(DateTime At, NamedRef? By);

public record WashResponse(
    Guid Id,
    Guid? ReservationId,
    string PlateNumber,
    WashStatus Status,
    DateTime StartedAt,
    DateTime? CompletedAt,
    decimal ListPriceRsd,
    decimal? PriceRsd,
    string? PriceReason,
    PaymentMethod? PaymentMethod,
    DateTime? VoidedAt,
    string? VoidReason,
    NamedRef Bay,
    NamedRef Service,
    NamedRef StartedBy,
    NamedRef? CompletedBy,
    LastCorrection? LastCorrection,
    List<WashExtraResponse> Extras);
