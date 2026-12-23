using System.Net;
using System.Net.Http.Json;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using WashBookPro.Api.Common.Extensions;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;

namespace WashBookPro.Api.Tests;

// Each test builds its own factory, so it gets a fresh limiter with a low limit
// and does not share counters with the rest of the suite.
[Collection(ApiCollection.Name)]
public sealed class RateLimitingTests(PostgresFixture fixture)
{
    private const int Limit = 2;

    [Theory]
    [InlineData("/reservations")]
    [InlineData("/auth/login")]
    [InlineData("/auth/customer/login")]
    [InlineData("/auth/customer/register")]
    public async Task Request_over_the_limit_returns_429(string path)
    {
        await using var factory = WithLowLimits();
        using var client = factory.CreateClient();
        var ct = TestContext.Current.CancellationToken;

        // The body does not matter: the limiter counts requests before the
        // controller runs, whatever the controller would answer.
        for (var i = 0; i < Limit; i++)
        {
            var allowed = await client.PostAsJsonAsync(path, new { }, ct);
            Assert.NotEqual(HttpStatusCode.TooManyRequests, allowed.StatusCode);
        }

        var rejected = await client.PostAsJsonAsync(path, new { }, ct);

        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);
        Assert.True(rejected.Headers.RetryAfter?.Delta > TimeSpan.Zero);
        var body = await rejected.Content.ReadFromJsonAsync<ErrorBody>(ct);
        Assert.False(string.IsNullOrWhiteSpace(body?.Error));
    }

    [Fact]
    public async Task Unlimited_endpoint_is_not_affected()
    {
        await using var factory = WithLowLimits();
        using var client = factory.CreateClient();
        var ct = TestContext.Current.CancellationToken;

        for (var i = 0; i < Limit + 3; i++)
        {
            var response = await client.GetAsync("/health", ct);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }
    }

    // ---- the daily window of public booking ------------------------------------------

    private const string ShortMessage = "Previše pokušaja. Pokušajte ponovo za nekoliko minuta.";
    private const string DailyMessage =
        "Limit online rezervacija za danas je dostignut. Za termin možete pozvati autopraonicu.";

    private static readonly TimeSpan Short = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan Day = TimeSpan.FromDays(1);

    [Fact]
    public void Daily_window_refuses_after_the_short_one_has_passed_and_refusals_are_not_counted()
    {
        var clock = new ManualClock();
        using var limiter = BookingLimiter(clock, shortLimit: 2, dailyLimit: 3);

        AssertAllowed(limiter);
        AssertAllowed(limiter);
        for (var i = 0; i < 10; i++)
            AssertRefused(limiter, Short, reason: null);

        clock.Advance(Short);

        // The ten refusals above left the third booking of the day free.
        AssertAllowed(limiter);
        AssertRefused(limiter, Day - Short, "daily");

        clock.Advance(Day - Short);
        AssertAllowed(limiter);
    }

    [Fact]
    public void With_both_windows_full_the_longer_wait_answers()
    {
        var clock = new ManualClock();
        using var limiter = BookingLimiter(clock, shortLimit: 2, dailyLimit: 2);

        AssertAllowed(limiter);
        AssertAllowed(limiter);
        clock.Advance(TimeSpan.FromMinutes(5));

        AssertRefused(limiter, Day - TimeSpan.FromMinutes(5), "daily");
    }

    // A partition that says it is idle is thrown away, and its counts with it.
    [Fact]
    public void Limiter_is_not_idle_while_the_daily_window_counts_something()
    {
        var clock = new ManualClock();
        using var limiter = BookingLimiter(clock, shortLimit: 2, dailyLimit: 3);
        AssertAllowed(limiter);

        clock.Advance(Short + TimeSpan.FromHours(1));
        Assert.Null(limiter.IdleDuration);

        clock.Advance(Day);
        Assert.NotNull(limiter.IdleDuration);
    }

    [Fact]
    public async Task Daily_limit_of_public_booking_has_its_own_text_and_retry_after()
    {
        await using var factory = WithBookingLimits(shortLimit: 100, dailyLimit: Limit);
        using var client = factory.CreateClient();

        for (var i = 0; i < Limit; i++)
            Assert.NotEqual(HttpStatusCode.TooManyRequests, (await BookAsync(client)).StatusCode);

        await AssertRejectedAsync(await BookAsync(client), DailyMessage, Day);
    }

    [Fact]
    public async Task Short_limit_of_public_booking_keeps_its_text_and_retry_after()
    {
        await using var factory = WithBookingLimits(shortLimit: Limit, dailyLimit: 100);
        using var client = factory.CreateClient();

        for (var i = 0; i < Limit; i++)
            Assert.NotEqual(HttpStatusCode.TooManyRequests, (await BookAsync(client)).StatusCode);

        await AssertRejectedAsync(await BookAsync(client), ShortMessage, Short);
    }

    // ---- which addresses are one client ----------------------------------------------

    [Theory]
    [InlineData("2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff")]
    [InlineData("203.0.113.7", "::ffff:203.0.113.7")]
    public async Task Addresses_of_one_client_share_the_limit(string first, string second)
    {
        await using var factory = WithBookingLimits(shortLimit: Limit, dailyLimit: 100);
        using var client = factory.CreateClient();

        for (var i = 0; i < Limit; i++)
            Assert.NotEqual(HttpStatusCode.TooManyRequests, (await BookAsync(client, first)).StatusCode);

        Assert.Equal(HttpStatusCode.TooManyRequests, (await BookAsync(client, second)).StatusCode);
    }

    [Theory]
    [InlineData("2001:db8:1:2::1", "2001:db8:1:3::1")]
    [InlineData("203.0.113.7", "203.0.113.8")]
    [InlineData("::ffff:203.0.113.7", "::ffff:203.0.113.8")]
    public async Task Different_clients_do_not_share_the_limit(string first, string second)
    {
        await using var factory = WithBookingLimits(shortLimit: Limit, dailyLimit: 100);
        using var client = factory.CreateClient();

        for (var i = 0; i < Limit; i++)
            Assert.NotEqual(HttpStatusCode.TooManyRequests, (await BookAsync(client, first)).StatusCode);

        Assert.Equal(HttpStatusCode.TooManyRequests, (await BookAsync(client, first)).StatusCode);
        Assert.NotEqual(HttpStatusCode.TooManyRequests, (await BookAsync(client, second)).StatusCode);
    }

    [Theory]
    [InlineData("203.0.113.7", "203.0.113.7")]
    [InlineData("::ffff:203.0.113.7", "203.0.113.7")]
    [InlineData("2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64")]
    [InlineData("fe80::1%3", "fe80::/64")]
    [InlineData(null, "unknown")]
    public void Client_key(string? address, string expected) =>
        Assert.Equal(expected, RateLimitingExtensions.ClientKey(address is null ? null : IPAddress.Parse(address)));

    [Fact]
    public async Task Walk_in_booking_by_signed_in_staff_is_not_limited()
    {
        await using var factory = WithBookingLimits(shortLimit: 1, dailyLimit: 1);
        using var s = await WashScenario.CreateAsync(fixture, factory);
        s.UseStaffToken();

        for (var hour = 9; hour < 12; hour++)
        {
            var response = await s.Client.PostAsJsonAsync("/reservations/walk-in", new
            {
                serviceId = s.Service.Id,
                bayId = s.Bay.Id,
                startsAt = $"2030-01-15T{hour:00}:00:00Z",
                customerName = "Test Customer",
                customerPhone = "0601234567",
            }, TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        }
    }

    private static MultiWindowRateLimiter BookingLimiter(TimeProvider clock, int shortLimit, int dailyLimit) =>
        new(clock, new(shortLimit, Short), new(dailyLimit, Day, "daily"));

    private static void AssertAllowed(RateLimiter limiter)
    {
        using var lease = limiter.AttemptAcquire();
        Assert.True(lease.IsAcquired);
    }

    private static void AssertRefused(RateLimiter limiter, TimeSpan retryAfter, string? reason)
    {
        using var lease = limiter.AttemptAcquire();
        Assert.False(lease.IsAcquired);
        Assert.True(lease.TryGetMetadata(MetadataName.RetryAfter, out var actualRetryAfter));
        Assert.Equal(retryAfter, actualRetryAfter);
        lease.TryGetMetadata(MetadataName.ReasonPhrase, out var actualReason);
        Assert.Equal(reason, actualReason);
    }

    // The window started a moment ago, so a little less than all of it is left.
    private static async Task AssertRejectedAsync(HttpResponseMessage response, string message, TimeSpan window)
    {
        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
        Assert.InRange(response.Headers.RetryAfter!.Delta!.Value, window - TimeSpan.FromMinutes(1), window);
        var body = await response.Content.ReadFromJsonAsync<ErrorBody>(TestContext.Current.CancellationToken);
        Assert.Equal(message, body?.Error);
    }

    private static Task<HttpResponseMessage> BookAsync(HttpClient client, string? address = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/reservations") { Content = JsonContent.Create(new { }) };
        if (address is not null)
            request.Headers.Add(RemoteAddressFilter.Header, address);
        return client.SendAsync(request, TestContext.Current.CancellationToken);
    }

    private WebApplicationFactory<Program> WithBookingLimits(int shortLimit, int dailyLimit) =>
        fixture.Factory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("RateLimiting:Reservations:PermitLimit", shortLimit.ToString());
            builder.UseSetting("RateLimiting:ReservationsDaily:PermitLimit", dailyLimit.ToString());
            builder.ConfigureTestServices(services => services.AddSingleton<IStartupFilter, RemoteAddressFilter>());
        });

    // The test server has no remote address; this gives a request the one in its header.
    private sealed class RemoteAddressFilter : IStartupFilter
    {
        public const string Header = "X-Test-Remote-Address";

        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use((context, nextMiddleware) =>
            {
                if (context.Request.Headers.TryGetValue(Header, out var address))
                    context.Connection.RemoteIpAddress = IPAddress.Parse(address.ToString());
                return nextMiddleware(context);
            });
            next(app);
        };
    }

    private sealed class ManualClock : TimeProvider
    {
        private long _ticks;

        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override long GetTimestamp() => _ticks;
        public void Advance(TimeSpan by) => _ticks += by.Ticks;
    }

    private WebApplicationFactory<Program> WithLowLimits() =>
        fixture.Factory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("RateLimiting:Reservations:PermitLimit", Limit.ToString());
            builder.UseSetting("RateLimiting:Login:PermitLimit", Limit.ToString());
        });

    private sealed record ErrorBody(string? Error);
}
