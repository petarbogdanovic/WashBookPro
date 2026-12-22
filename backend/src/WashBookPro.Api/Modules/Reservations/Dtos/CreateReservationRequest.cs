namespace WashBookPro.Api.Modules.Reservations;
using System.ComponentModel.DataAnnotations;

public partial class ReservationsController
{
    public record CreateReservationRequest
    {
        [Required]
        [MaxLength(100)]
        public string TenantSlug { get; init; } = string.Empty;
        public Guid ServiceId { get; init; }
        public Guid BayId { get; init; }
        public DateTime StartsAt { get; init; }
        // The limit counts the trimmed plate, which is what gets stored.
        [MaxLength(16)]
        public string? PlateNumber
        {
            get;
            init => field = value?.Trim();
        }
        [Required]
        // The three customer limits match the account, which prefills the booking form
        // (first and last name of 100 each, joined).
        [MaxLength(201)]
        public string CustomerName { get; init; } = string.Empty;
        [Required]
        [MaxLength(50)]
        public string CustomerPhone { get; init; } = string.Empty;
        [Required]
        [EmailAddress]
        [MaxLength(256)]
        public string CustomerEmail { get; init; } = string.Empty;
        [MaxLength(500)]
        public string? Notes { get; init; }
    }
}
