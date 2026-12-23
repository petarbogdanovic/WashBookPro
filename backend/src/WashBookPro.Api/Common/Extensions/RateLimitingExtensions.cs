using System.Globalization;
using System.Security.Claims;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;

namespace WashBookPro.Api.Common.Extensions;

// Fixed-window limits on endpoints that can be abused. Per IP on the anonymous ones:
// public booking (spam reservations, Customer table growth), login/register
// (password guessing) and logout. Per signed-in user on the terminal PIN, because a
// wash shares one address. Limits come from the RateLimiting config section, so
// they can be tuned per environment without a code change.
public static class RateLimitingExtensions
{
    public const string PublicReservationsPolicy = "public-reservations";
    public const string LoginPolicy = "login";
    public const string LogoutPolicy = "logout";
    public const string TerminalSessionPolicy = "terminal-session";

    private const string RejectionMessage = "Previše pokušaja. Pokušajte ponovo za nekoliko minuta.";

    public static IServiceCollection AddWashBookRateLimiting(this IServiceCollection services, IConfiguration config)
    {
        var reservations = ReadWindow(config, "RateLimiting:Reservations");
        var login = ReadWindow(config, "RateLimiting:Login");
        var logout = ReadWindow(config, "RateLimiting:Logout");
        var terminalSession = ReadWindow(config, "RateLimiting:TerminalSession");

        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.OnRejected = async (context, cancellationToken) =>
            {
                int? retryAfterSeconds = null;
                if (context.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter))
                {
                    retryAfterSeconds = (int)Math.Ceiling(retryAfter.TotalSeconds);
                    context.HttpContext.Response.Headers.RetryAfter =
                        retryAfterSeconds.Value.ToString(CultureInfo.InvariantCulture);
                }

                // The terminal counts the seconds down, as it does for a locked worker.
                var policy = context.HttpContext.GetEndpoint()?.Metadata
                    .GetMetadata<EnableRateLimitingAttribute>()?.PolicyName;
                object body = policy == TerminalSessionPolicy
                    ? new { error = RejectionMessage, retryAfterSeconds }
                    : new { error = RejectionMessage };

                await context.HttpContext.Response.WriteAsJsonAsync(body, cancellationToken);
            };

            options.AddPolicy(PublicReservationsPolicy, httpContext => FixedWindowPerIp(httpContext, reservations));
            options.AddPolicy(LoginPolicy, httpContext => FixedWindowPerIp(httpContext, login));
            options.AddPolicy(LogoutPolicy, httpContext => FixedWindowPerIp(httpContext, logout));
            options.AddPolicy(TerminalSessionPolicy, httpContext => FixedWindowPerUser(httpContext, terminalSession));
        });

        return services;
    }

    // Behind Caddy the real client IP comes from X-Forwarded-For
    // (ASPNETCORE_FORWARDEDHEADERS_ENABLED in docker-compose.prod.yml).
    // Requests without a remote IP (e.g. the test server) share one bucket.
    private static RateLimitPartition<string> FixedWindowPerIp(HttpContext httpContext, FixedWindowRateLimiterOptions window) =>
        RateLimitPartition.GetFixedWindowLimiter(
            httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown",
            _ => window);

    // The "sub" claim, which the JWT handler maps to NameIdentifier. A request without
    // one is not counted: authorization refuses it.
    private static RateLimitPartition<string> FixedWindowPerUser(HttpContext httpContext, FixedWindowRateLimiterOptions window) =>
        httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier) is { } userId
            ? RateLimitPartition.GetFixedWindowLimiter(userId, _ => window)
            : RateLimitPartition.GetNoLimiter("anonymous");

    private static FixedWindowRateLimiterOptions ReadWindow(IConfiguration config, string section)
    {
        var permitLimit = config.GetValue<int?>($"{section}:PermitLimit")
            ?? throw new InvalidOperationException($"{section}:PermitLimit is not configured.");
        var windowMinutes = config.GetValue<int?>($"{section}:WindowMinutes")
            ?? throw new InvalidOperationException($"{section}:WindowMinutes is not configured.");

        return new FixedWindowRateLimiterOptions
        {
            PermitLimit = permitLimit,
            Window = TimeSpan.FromMinutes(windowMinutes),
            QueueLimit = 0,
        };
    }
}
