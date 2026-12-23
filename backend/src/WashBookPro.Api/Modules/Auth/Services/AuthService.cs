using System.Data;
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

public class AuthService(AppDbContext db, IConfiguration config, TimeProvider timeProvider) : IAuthService
{
    private static readonly TimeSpan RefreshTokenLifetime = TimeSpan.FromDays(7);

    // How long a replaced refresh token still works, once.
    private static readonly TimeSpan PreviousTokenGrace = TimeSpan.FromMinutes(5);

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
    DateTimeOffset? refreshExpiresAt = timeProvider.GetUtcNow() + RefreshTokenLifetime;
    // All four columns in one UPDATE: SaveChanges would skip a previous token that
    // a parallel refresh stored after the user was read.
    await db.Users
        .IgnoreQueryFilters()
        .Where(u => u.Id == user.Id)
        .ExecuteUpdateAsync(set => set
            .SetProperty(u => u.RefreshToken, refreshToken)
            .SetProperty(u => u.RefreshTokenExpiresAt, refreshExpiresAt)
            .SetProperty(u => u.PreviousRefreshToken, (string?)null)
            .SetProperty(u => u.PreviousRefreshTokenExpiresAt, (DateTimeOffset?)null));

    var (accessToken, expiresAt) = GenerateAccessToken(user);
    return new AuthResponse(accessToken, refreshToken, expiresAt, tenant?.Slug ?? string.Empty);
}

    // Cancelled when the client is gone: nothing is committed, so the request it
    // abandoned does not revoke the token of its repetition.
    public async Task<AuthResponse> RefreshAsync(RefreshRequest request, CancellationToken cancellationToken)
    {
        var token = request.RefreshToken;
        await using var transaction =
            await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);

        // The row lock makes the rotation atomic. It has to be one query over both
        // columns: a request that waited for another rotation re-checks the changed
        // row and finds its token as the previous one.
        var user = await db.Users
            .FromSqlInterpolated(
                $"""SELECT * FROM "Users" WHERE "RefreshToken" = {token} OR "PreviousRefreshToken" = {token} FOR UPDATE""")
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(cancellationToken);

        var now = timeProvider.GetUtcNow();
        var isCurrent = user?.RefreshToken == token;
        var valid = user is not null && (isCurrent
            ? !(user.RefreshTokenExpiresAt < now)
            : now < user.PreviousRefreshTokenExpiresAt);
        if (user is null || !valid)
            throw new UnauthorizedAccessException("Invalid or expired refresh token.");

        // A rotated current token becomes the previous one. The previous token is
        // used up by its one extra use, and the current one, whose answer the caller
        // did not get, is revoked: only the new token stays valid, never a second session.
        // A used up token has no expiry: it cannot refresh, but sign-out still finds it.
        if (isCurrent)
        {
            var graceEnd = now + PreviousTokenGrace;
            user.PreviousRefreshToken = token;
            user.PreviousRefreshTokenExpiresAt =
                user.RefreshTokenExpiresAt < graceEnd ? user.RefreshTokenExpiresAt : graceEnd;
        }
        else
        {
            user.PreviousRefreshTokenExpiresAt = null;
        }

        var refreshToken = Guid.NewGuid().ToString();
        user.RefreshToken = refreshToken;
        user.RefreshTokenExpiresAt = now + RefreshTokenLifetime;
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        var (accessToken, expiresAt) = GenerateAccessToken(user);
        return new AuthResponse(accessToken, refreshToken, expiresAt, string.Empty);
    }

    // One conditional UPDATE: a token that a newer sign-in or refresh has replaced
    // matches no row, so the newer session stays. The previous token also ends the
    // session, even when used up or past its 5 minutes: a tablet that lost an answer
    // holds only that one.
    public async Task LogoutAsync(string? refreshToken)
    {
        if (string.IsNullOrEmpty(refreshToken)) return;

        await db.Users
            .IgnoreQueryFilters()
            .Where(u => u.RefreshToken == refreshToken || u.PreviousRefreshToken == refreshToken)
            .ExecuteUpdateAsync(set => set
                .SetProperty(u => u.RefreshToken, (string?)null)
                .SetProperty(u => u.RefreshTokenExpiresAt, (DateTimeOffset?)null)
                .SetProperty(u => u.PreviousRefreshToken, (string?)null)
                .SetProperty(u => u.PreviousRefreshTokenExpiresAt, (DateTimeOffset?)null));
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
