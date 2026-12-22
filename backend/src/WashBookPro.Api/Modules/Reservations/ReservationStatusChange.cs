using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Reservations.Entities;
using WashBookPro.Api.Modules.Washes;

namespace WashBookPro.Api.Modules.Reservations;

// Shared by the reservation and wash endpoints, so every status change takes the same
// row lock and leaves the same audit row. Lock order: a wash row (if any) before its
// reservation row.
internal static class ReservationStatusChange
{
    // Needs an open transaction. Another tenant's id gives null.
    public static Task<Reservation?> LockReservationAsync(this AppDbContext db, Guid reservationId, Guid tenantId) =>
        db.Reservations
            .FromSqlInterpolated(
                $"""SELECT * FROM "Reservations" WHERE "Id" = {reservationId} AND "TenantId" = {tenantId} FOR UPDATE""")
            .FirstOrDefaultAsync();

    public static void SetReservationStatus(
        this IAuditWriter audit, Reservation reservation, ReservationStatus status)
    {
        audit.Add(
            nameof(Reservation),
            reservation.Id,
            "reservation.status",
            oldValue: new { reservation.Status },
            newValue: new { Status = status });
        reservation.Status = status;
    }
}
