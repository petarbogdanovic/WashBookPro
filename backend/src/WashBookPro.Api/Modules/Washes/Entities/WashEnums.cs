namespace WashBookPro.Api.Modules.Washes.Entities;

// Both serialize as integers (no JsonStringEnumConverter).
public enum PaymentMethod
{
    Cash = 0,
    Card = 1,
}

// Derived from the timestamps, not stored.
public enum WashStatus
{
    InProgress = 0,
    Completed = 1,
    Voided = 2,
}
