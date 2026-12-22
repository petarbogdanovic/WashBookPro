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
        public string CustomerName { get; init; } = string.Empty;
        [Required]
        public string CustomerPhone { get; init; } = string.Empty;
        // Optional: a booking taken over the phone. Blank is stored as null.
        [EmailAddress]
        public string? CustomerEmail
        {
            get;
            init => field = string.IsNullOrWhiteSpace(value) ? null : value;
        }
        public string? Notes { get; init; }
    }
}
