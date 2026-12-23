namespace WashBookPro.Api.Modules.Workers.Dtos;

// Strings are nullable so a missing value gets the same { error } answer as a bad one.
public record CreateWorkerRequest(string? Name, string? Pin);

public record UpdateWorkerRequest(string? Name, bool? IsActive);

public record SetPinRequest(string? Pin);

public record TerminalSessionRequest(Guid WorkerId, string? Pin);

public record WorkerResponse(Guid Id, string Name, bool IsActive, bool IsLocked);

public record TerminalWorkerResponse(Guid Id, string Name);

public record TerminalSessionResponse(string Token, DateTimeOffset ExpiresAt, TerminalWorkerResponse Worker);
