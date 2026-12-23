namespace WashBookPro.Api.Modules.Reservations;
using System.ComponentModel.DataAnnotations;

public partial class ReservationsController
{
    public record WalkInRequest
    {
        public Guid ServiceId { get; init; }
        public Guid BayId { get; init; }
        public DateTime StartsAt { get; init; }
        [Required]
        // The three customer limits match the account, which prefills the booking form
        // (first and last name of 100 each, joined).
        [MaxLength(201)]
        public string CustomerName { get; init; } = string.Empty;
        [Required]
        [MaxLength(50)]
        public string CustomerPhone { get; init; } = string.Empty;
        // Optional: a booking taken over the phone. Blank is stored as null.
        [EmailAddress]
        [MaxLength(256)]
        public string? CustomerEmail
        {
            get;
            init => field = string.IsNullOrWhiteSpace(value) ? null : value;
        }
        [MaxLength(500)]
        public string? Notes { get; init; }
    }
}
