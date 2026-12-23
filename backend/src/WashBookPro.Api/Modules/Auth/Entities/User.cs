using WashBookPro.Api.Common.Persistence;

namespace WashBookPro.Api.Modules.Auth.Entities;

public class User : ITenantScoped
{
    public Guid Id { get; set; }
    public Guid TenantId { get; set; }
    // public string FirstName { get; set; }
    // public string LastName { get; set; }
    // public string? GoogleId { get; set; } 
    public string Email { get; set; } = string.Empty;
    public string PasswordHash { get; set; } = string.Empty;
    public string Role { get; set; } = string.Empty;
    public string? RefreshToken { get; set; }
    public DateTimeOffset? RefreshTokenExpiresAt { get; set; }
    // The token the last refresh replaced: it works once more, for a client that
    // never got the answer.
    public string? PreviousRefreshToken { get; set; }
    public DateTimeOffset? PreviousRefreshTokenExpiresAt { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}
