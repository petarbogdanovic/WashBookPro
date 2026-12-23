public enum ReservationStatus
{
    Pending = 0,
    Confirmed = 1,
    InProgress = 2,
    Completed = 3,
    Cancelled = 4,
    // Customer never showed up. Frees the slot exactly like Cancelled.
    NoShow = 5
}
