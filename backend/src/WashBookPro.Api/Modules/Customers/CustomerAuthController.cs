using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Google;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using Npgsql;
using WashBookPro.Api.Common.Extensions;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Customers.Dtos;
using WashBookPro.Api.Modules.Customers.Entities;

namespace WashBookPro.Api.Modules.Customers;

[ApiController]
[Route("auth/customer")]
public class CustomerAuthController(
    AppDbContext db,
    IConfiguration config,
    ILogger<CustomerAuthController> logger) : ControllerBase
{
    private const string InvalidCredentialsError = "Invalid credentials.";
    private const string InvalidSessionError = "Invalid or expired refresh token.";
    private const string WrongPasswordError = "Trenutna lozinka nije ispravna.";

    private static readonly string NoPasswordHash = BCrypt.Net.BCrypt.HashPassword(Guid.NewGuid().ToString());

    // POST /auth/customer/register
    [HttpPost("register")]
    [EnableRateLimiting(RateLimitingExtensions.LoginPolicy)]
    public async Task<IActionResult> Register(CustomerRegisterRequest request)
    {
        var exists = await db.CustomerAccounts.AnyAsync(c => c.Email == request.Email);
        if (exists)
            return Conflict(new { error = "Email already registered." });

        var refreshToken = Guid.NewGuid().ToString();

        var customer = new CustomerAccount
        {
            Id = Guid.NewGuid(),
            FirstName = request.FirstName,
            LastName = request.LastName,
            Email = request.Email,
            PhoneNumber = request.PhoneNumber,
            PasswordHash = BCrypt.Net.BCrypt.HashPassword(request.Password),
            RefreshToken = refreshToken,
            RefreshTokenExpiresAt = DateTimeOffset.UtcNow.AddDays(30),
            CreatedAt = DateTimeOffset.UtcNow,
        };

        db.CustomerAccounts.Add(customer);
        await db.SaveChangesAsync();

        var (accessToken, expiresAt) = GenerateAccessToken(customer);
        return Ok(new CustomerAuthResponse(accessToken, refreshToken, expiresAt));
    }

    // POST /auth/customer/login
    [HttpPost("login")]
    [EnableRateLimiting(RateLimitingExtensions.LoginPolicy)]
    public async Task<IActionResult> Login(CustomerLoginRequest request)
    {
        var customer = await db.CustomerAccounts.SingleOrDefaultAsync(c => c.Email == request.Email);

        // Always one hash check, so the time does not tell an unknown address or an
        // account without a password from a wrong password.
        var matches = BCrypt.Net.BCrypt.Verify(request.Password, customer?.PasswordHash ?? NoPasswordHash);
        if (customer?.PasswordHash is null || !matches)
            return Unauthorized(new { error = InvalidCredentialsError });

        var refreshToken = Guid.NewGuid().ToString();
        customer.RefreshToken = refreshToken;
        customer.RefreshTokenExpiresAt = DateTimeOffset.UtcNow.AddDays(30);
        if (!await TrySaveAccountAsync())
            return Unauthorized(new { error = InvalidCredentialsError });

        var (accessToken, expiresAt) = GenerateAccessToken(customer);
        return Ok(new CustomerAuthResponse(accessToken, refreshToken, expiresAt));
    }

    // POST /auth/customer/refresh
    [HttpPost("refresh")]
    public async Task<IActionResult> Refresh(CustomerRefreshRequest request)
    {
        var customer = await db.CustomerAccounts
            .SingleOrDefaultAsync(c => c.RefreshToken == request.RefreshToken);

        if (customer is null || customer.RefreshTokenExpiresAt < DateTimeOffset.UtcNow)
            return Unauthorized(new { error = InvalidSessionError });

        var refreshToken = Guid.NewGuid().ToString();
        customer.RefreshToken = refreshToken;
        customer.RefreshTokenExpiresAt = DateTimeOffset.UtcNow.AddDays(30);
        if (!await TrySaveAccountAsync())
            return Unauthorized(new { error = InvalidSessionError });

        var (accessToken, expiresAt) = GenerateAccessToken(customer);
        return Ok(new CustomerAuthResponse(accessToken, refreshToken, expiresAt));
    }

    // GET /auth/google
    [HttpGet("/auth/google")]
    public IActionResult GoogleLogin()
    {
        var props = new AuthenticationProperties { RedirectUri = "/auth/google/complete" };
        return Challenge(props, GoogleDefaults.AuthenticationScheme);
    }

    // GET /auth/google/complete  (after Google middleware handles /auth/google/callback)
    [HttpGet("/auth/google/complete")]
    public async Task<IActionResult> GoogleComplete()
    {
        var result = await HttpContext.AuthenticateAsync("ExternalCookie");
        if (!result.Succeeded)
            return Unauthorized(new { error = "Google authentication failed." });

        var email = result.Principal!.FindFirstValue(ClaimTypes.Email);
        var googleId = result.Principal.FindFirstValue(ClaimTypes.NameIdentifier);
        var firstName = result.Principal.FindFirstValue(ClaimTypes.GivenName) ?? string.Empty;
        var lastName = result.Principal.FindFirstValue(ClaimTypes.Surname) ?? string.Empty;

        if (email is null || googleId is null)
            return Unauthorized(new { error = "Google did not return required claims." });

        CustomerAccount customer;
        string refreshToken;
        try
        {
            (customer, refreshToken) = await SignInWithGoogleAsync(email, googleId, firstName, lastName);
        }
        catch (DbUpdateException ex) when (ex is DbUpdateConcurrencyException
            || ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            // Another request changed the password or created the account meanwhile:
            // once more, on the account as it is now.
            db.ChangeTracker.Clear();
            (customer, refreshToken) = await SignInWithGoogleAsync(email, googleId, firstName, lastName);
        }

        await HttpContext.SignOutAsync("ExternalCookie");

        var (accessToken, expiresAt) = GenerateAccessToken(customer);

        var frontendBase = config["Frontend:BaseUrl"] ?? "http://localhost:3000";
        return Redirect($"{frontendBase}/auth/callback?token={Uri.EscapeDataString(accessToken)}&refresh={Uri.EscapeDataString(refreshToken)}");
    }

    // Finds or creates the account, links Google to it and opens a new session.
    private async Task<(CustomerAccount Customer, string RefreshToken)> SignInWithGoogleAsync(
        string email, string googleId, string firstName, string lastName)
    {
        var customer = await db.CustomerAccounts.SingleOrDefaultAsync(c => c.Email == email);

        if (customer is null)
        {
            customer = new CustomerAccount
            {
                Id = Guid.NewGuid(),
                FirstName = firstName,
                LastName = lastName,
                Email = email,
                PhoneNumber = string.Empty,
                GoogleId = googleId,
                CreatedAt = DateTimeOffset.UtcNow,
            };
            db.CustomerAccounts.Add(customer);
        }
        else if (customer.GoogleId is null)
        {
            customer.GoogleId = googleId;
            // Registration does not check the email, so somebody else may have set this
            // password. Their session ends too: an account has one refresh token, and
            // it is replaced below.
            customer.PasswordHash = null;
        }

        var refreshToken = Guid.NewGuid().ToString();
        customer.RefreshToken = refreshToken;
        customer.RefreshTokenExpiresAt = DateTimeOffset.UtcNow.AddDays(30);
        await db.SaveChangesAsync();

        return (customer, refreshToken);
    }

    // GET /auth/customer/me
    [HttpGet("me")]
    [Authorize(Roles = "Customer")]
    public async Task<IActionResult> GetMe()
    {
        var customerId = Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);
        var customer = await db.CustomerAccounts.FindAsync(customerId);
        if (customer is null) return NotFound();

        return Ok(new CustomerResponse(
            customer.Id, customer.FirstName, customer.LastName,
            customer.Email, customer.PhoneNumber));
    }

    // PUT /auth/customer/me
    [HttpPut("me")]
    [Authorize(Roles = "Customer")]
    public async Task<IActionResult> UpdateMe(UpdateCustomerRequest request)
    {
        var customerId = Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);
        var customer = await db.CustomerAccounts.FindAsync(customerId);
        if (customer is null) return NotFound();

        if (request.FirstName is not null) customer.FirstName = request.FirstName;
        if (request.LastName is not null) customer.LastName = request.LastName;
        if (request.PhoneNumber is not null) customer.PhoneNumber = request.PhoneNumber;

        if (!await TrySaveAccountAsync())
            return Unauthorized(new { error = InvalidSessionError });

        return Ok(new CustomerResponse(
            customer.Id, customer.FirstName, customer.LastName,
            customer.Email, customer.PhoneNumber));
    }

    // PUT /auth/customer/me/email
    [HttpPut("me/email")]
    [Authorize(Roles = "Customer")]
    public async Task<IActionResult> ChangeEmail(ChangeEmailRequest request)
    {
        if (!IsValidEmail(request.NewEmail))
            return BadRequest(new { error = "Neispravan format email adrese." });

        var customerId = Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);
        var customer = await db.CustomerAccounts.FindAsync(customerId);
        if (customer is null) return NotFound();

        if (customer.PasswordHash is null ||
            !BCrypt.Net.BCrypt.Verify(request.CurrentPassword, customer.PasswordHash))
            return BadRequest(new { error = WrongPasswordError });

        var emailTaken = await db.CustomerAccounts
            .AnyAsync(c => c.Email == request.NewEmail && c.Id != customerId);
        if (emailTaken)
            return Conflict(new { error = "Email adresa je već zauzeta." });

        customer.Email = request.NewEmail;
        if (!await TrySaveAccountAsync())
            return Unauthorized(new { error = WrongPasswordError });

        // TODO: send verification email to new address in Faza 2
        logger.LogInformation("Customer {CustomerId} changed email", customerId);

        return NoContent();
    }

    // PUT /auth/customer/me/password
    [HttpPut("me/password")]
    [Authorize(Roles = "Customer")]
    public async Task<IActionResult> ChangePassword(ChangePasswordRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.NewPassword) || request.NewPassword.Length < 6)
            return BadRequest(new { error = "Nova lozinka mora imati najmanje 6 karaktera." });

        var customerId = Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!);
        var customer = await db.CustomerAccounts.FindAsync(customerId);
        if (customer is null) return NotFound();

        if (customer.PasswordHash is null ||
            !BCrypt.Net.BCrypt.Verify(request.CurrentPassword, customer.PasswordHash))
            return BadRequest(new { error = WrongPasswordError });

        customer.PasswordHash = BCrypt.Net.BCrypt.HashPassword(request.NewPassword);

        // Token rotation: issue new pair for current device, invalidate all others.
        var newRefresh = Guid.NewGuid().ToString();
        customer.RefreshToken = newRefresh;
        customer.RefreshTokenExpiresAt = DateTimeOffset.UtcNow.AddDays(30);
        if (!await TrySaveAccountAsync())
            return Unauthorized(new { error = WrongPasswordError });

        logger.LogInformation(
            "Customer {CustomerId} changed password. All other sessions invalidated via token rotation.",
            customerId);

        var (accessToken, expiresAt) = GenerateAccessToken(customer);
        return Ok(new CustomerAuthResponse(accessToken, newRefresh, expiresAt));
    }

    // False when the password changed after this request read the account: nothing is saved.
    private async Task<bool> TrySaveAccountAsync()
    {
        try
        {
            await db.SaveChangesAsync();
            return true;
        }
        catch (DbUpdateConcurrencyException)
        {
            return false;
        }
    }

    private (string token, DateTimeOffset expiresAt) GenerateAccessToken(CustomerAccount customer)
    {
        var secret = config["Jwt:Secret"] ?? throw new InvalidOperationException("Jwt:Secret not configured.");
        var key = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(secret));
        var creds = new SigningCredentials(key, SecurityAlgorithms.HmacSha256);
        var expiresAt = DateTimeOffset.UtcNow.AddMinutes(15);

        var claims = new[]
        {
            new Claim(JwtRegisteredClaimNames.Sub, customer.Id.ToString()),
            new Claim(JwtRegisteredClaimNames.GivenName, customer.FirstName),
            new Claim(JwtRegisteredClaimNames.FamilyName, customer.LastName),
            new Claim(JwtRegisteredClaimNames.Email, customer.Email),
            new Claim(ClaimTypes.Role, "Customer"),
        };

        var token = new JwtSecurityToken(
            issuer: config["Jwt:Issuer"],
            audience: config["Jwt:Audience"],
            claims: claims,
            expires: expiresAt.UtcDateTime,
            signingCredentials: creds);

        return (new JwtSecurityTokenHandler().WriteToken(token), expiresAt);
    }

    private static bool IsValidEmail(string email)
    {
        try
        {
            var addr = new System.Net.Mail.MailAddress(email);
            return addr.Address == email;
        }
        catch
        {
            return false;
        }
    }
}
