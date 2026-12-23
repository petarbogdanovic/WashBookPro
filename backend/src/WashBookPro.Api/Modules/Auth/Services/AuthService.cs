using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Auth.Dtos;
using WashBookPro.Api.Modules.Auth.Entities;
using WashBookPro.Api.Modules.Workers;

namespace WashBookPro.Api.Modules.Auth.Services;

public class AuthService(AppDbContext db, IConfiguration config) : IAuthService
{
  public async Task<AuthResponse> LoginAsync(LoginRequest request)
{
    var email = StaffEmail.Normalize(request.Email);
    if (email.Length == 0 || string.IsNullOrEmpty(request.Password))
        throw new UnauthorizedAccessException("Invalid credentials.");

    var user = await db.Users
        .IgnoreQueryFilters()
        .SingleOrDefaultAsync(u => u.Email == email);

    if (user is null || !BCrypt.Net.BCrypt.Verify(request.Password, user.PasswordHash))
        throw new UnauthorizedAccessException("Invalid credentials.");

    var tenant = await db.Tenants
        .IgnoreQueryFilters()
        .SingleOrDefaultAsync(t => t.Id == user.TenantId);

    var refreshToken = Guid.NewGuid().ToString();
    user.RefreshToken = refreshToken;
    user.RefreshTokenExpiresAt = DateTimeOffset.UtcNow.AddDays(7);
    await db.SaveChangesAsync();

    var (accessToken, expiresAt) = GenerateAccessToken(user);
    return new AuthResponse(accessToken, refreshToken, expiresAt, tenant?.Slug ?? string.Empty);
}

    public async Task<AuthResponse> RefreshAsync(RefreshRequest request)
    {
        var user = await db.Users
            .IgnoreQueryFilters()
            .SingleOrDefaultAsync(u => u.RefreshToken == request.RefreshToken);

        if (user is null || user.RefreshTokenExpiresAt < DateTimeOffset.UtcNow)
            throw new UnauthorizedAccessException("Invalid or expired refresh token.");

        var refreshToken = Guid.NewGuid().ToString();
        user.RefreshToken = refreshToken;
        user.RefreshTokenExpiresAt = DateTimeOffset.UtcNow.AddDays(7);
        await db.SaveChangesAsync();

        var (accessToken, expiresAt) = GenerateAccessToken(user);
        return new AuthResponse(accessToken, refreshToken, expiresAt, string.Empty);
    }

    // One conditional UPDATE: a token that a newer sign-in or refresh has replaced
    // matches no row, so the newer session stays.
    public async Task LogoutAsync(string? refreshToken)
    {
        if (string.IsNullOrEmpty(refreshToken)) return;

        await db.Users
            .IgnoreQueryFilters()
            .Where(u => u.RefreshToken == refreshToken)
            .ExecuteUpdateAsync(set => set
                .SetProperty(u => u.RefreshToken, (string?)null)
                .SetProperty(u => u.RefreshTokenExpiresAt, (DateTimeOffset?)null));
    }

    // Shared tablet (ADR-032): the role is always Worker, even when an owner is
    // signed in on the tablet, and there is no refresh token.
    public (string token, DateTimeOffset expiresAt) CreateTerminalToken(Guid userId, Guid tenantId, Guid workerId) =>
        WriteAccessToken(userId, tenantId, "Worker", new Claim(HttpContextWorkerContext.ClaimType, workerId.ToString()));

    private (string token, DateTimeOffset expiresAt) GenerateAccessToken(User user) =>
        WriteAccessToken(user.Id, user.TenantId, user.Role);

    private (string token, DateTimeOffset expiresAt) WriteAccessToken(
        Guid userId, Guid tenantId, string role, params Claim[] extraClaims)
    {
        var secret = config["Jwt:Secret"] ?? throw new InvalidOperationException("Jwt:Secret not configured.");
        var key = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(secret));
        var creds = new SigningCredentials(key, SecurityAlgorithms.HmacSha256);
        var expiresAt = DateTimeOffset.UtcNow.AddMinutes(15);

        Claim[] claims =
        [
            new(JwtRegisteredClaimNames.Sub, userId.ToString()),
            new("tenant_id", tenantId.ToString()),
            new(ClaimTypes.Role, role),
            .. extraClaims,
        ];

        var token = new JwtSecurityToken(
            issuer: config["Jwt:Issuer"],
            audience: config["Jwt:Audience"],
            claims: claims,
            expires: expiresAt.UtcDateTime,
            signingCredentials: creds);

        return (new JwtSecurityTokenHandler().WriteToken(token), expiresAt);
    }
}
