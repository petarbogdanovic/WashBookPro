using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace WashBookPro.Api.Tests.Infrastructure;

// A server whose clock stands still, so a test means the same at any time of day.
public sealed class FixedClock(DateTimeOffset now) : TimeProvider
{
    public override DateTimeOffset GetUtcNow() => now;

    public static WebApplicationFactory<Program> Factory(PostgresFixture fixture, DateTimeOffset now) =>
        fixture.Factory.WithWebHostBuilder(b =>
            b.ConfigureTestServices(x => x.AddSingleton<TimeProvider>(new FixedClock(now))));
}
