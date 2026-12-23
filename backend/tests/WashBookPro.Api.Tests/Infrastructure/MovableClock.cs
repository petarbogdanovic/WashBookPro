using System.Globalization;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace WashBookPro.Api.Tests.Infrastructure;

// A server clock the test sets, so a whole story over several days can be told through
// the API at any time of day. Access token lifetimes use the real clock and are not affected.
public sealed class MovableClock : TimeProvider
{
    private long _ticks;

    public MovableClock(string utc) => Set(utc);

    // For public bookings on the test dates in January 2030: online booking reaches
    // only 60 days ahead.
    public static MovableClock BeforeTestBookings() => new("2030-01-01T09:00:00Z");

    public override DateTimeOffset GetUtcNow() => new(Interlocked.Read(ref _ticks), TimeSpan.Zero);

    public void Set(string utc) => Interlocked.Exchange(ref _ticks, Utc(utc).Ticks);

    public static DateTime Utc(string value) => DateTimeOffset.Parse(value, CultureInfo.InvariantCulture).UtcDateTime;

    public WebApplicationFactory<Program> Factory(PostgresFixture fixture) =>
        fixture.Factory.WithWebHostBuilder(b =>
            b.ConfigureTestServices(x => x.AddSingleton<TimeProvider>(this)));
}
