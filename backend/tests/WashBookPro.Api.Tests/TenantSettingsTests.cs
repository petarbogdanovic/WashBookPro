using System.Collections.Concurrent;
using System.Data.Common;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using WashBookPro.Api.Common.Email;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Tests.Infrastructure;
using Xunit;
using static WashBookPro.Api.Tests.Infrastructure.WashScenario;

namespace WashBookPro.Api.Tests;

// The wash's data, logo and color: what the owner may save and what the public sees.
[Collection(ApiCollection.Name)]
public sealed class TenantSettingsTests(PostgresFixture fixture)
{
    private const string Url = "/tenant/settings";
    private const string LogoUrl = "/tenant/logo";
    private const int MaxLogoBytes = 200 * 1024;
    private const string ControlCharacterError = "Naziv, adresa i telefon ne smeju da sadrže kontrolne znakove.";
    private const string NameError = "Naziv mora imati od 2 do 100 znakova.";
    private const string AddressError = "Adresa može imati najviše 200 znakova.";
    private const string PhoneError = "Telefon može imati najviše 32 znaka.";
    private const string ColorError = "Boju unesite u obliku #RRGGBB.";
    private const string LogoTypeError = "Logo mora biti PNG, JPEG ili WebP slika.";
    private const string LogoSizeError = "Logo može imati najviše 200 KB.";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string PublicLogo(WashScenario s) => $"/tenants/by-slug/{s.Tenant.Slug}/logo";

    // ---- settings -------------------------------------------------------------------

    [Fact]
    public async Task Saved_settings_are_trimmed_and_public_at_once()
    {
        using var s = await OwnerAsync();
        using var client = fixture.Factory.CreateClient();
        var first = await s.Client.GetFromJsonAsync<JsonElement>(Url, Ct);
        var publicBefore = await client.GetFromJsonAsync<JsonElement>($"/tenants/by-slug/{s.Tenant.Slug}", Ct);

        var response = await s.Client.PutAsJsonAsync(Url, new
        {
            name = "  Perić  ",
            address = " Obrenovićeva 1 ",
            phone = " 018/123-456 ",
            brandColor = "#1a2B3c",
            slug = "another-slug",
        }, Ct);

        Assert.Equal(
            ["name", "slug", "address", "phone", "brandColor", "logoVersion"],
            first.EnumerateObject().Select(p => p.Name));
        Assert.Equal(JsonValueKind.Null, publicBefore.GetProperty("brandColor").ValueKind);
        Assert.Equal(JsonValueKind.Null, publicBefore.GetProperty("logoVersion").ValueKind);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var saved = await JsonAsync(response);
        Assert.Equal(("Perić", s.Tenant.Slug, "Obrenovićeva 1", "018/123-456", "#1a2B3c"), Values(saved));
        Assert.Equal(saved.GetRawText(), (await s.Client.GetFromJsonAsync<JsonElement>(Url, Ct)).GetRawText());
        var after = await client.GetFromJsonAsync<JsonElement>($"/tenants/by-slug/{s.Tenant.Slug}", Ct);
        Assert.Equal(("Perić", s.Tenant.Slug, "Obrenovićeva 1", "018/123-456", "#1a2B3c"), Values(after));
    }

    [Theory]
    [InlineData("")]
    [InlineData(null)]
    [InlineData("   ")]
    public async Task Empty_address_and_phone_are_saved_as_null(string? value)
    {
        using var s = await OwnerAsync();
        await s.Client.PutAsJsonAsync(Url, Body(address: "Ulica 1", phone: "018", brandColor: "#000000"), Ct);

        var response = await s.Client.PutAsJsonAsync(
            Url, Body(address: value, phone: value, brandColor: value == "   " ? "" : value), Ct);

        var saved = await JsonAsync(response);
        foreach (var field in new[] { "address", "phone", "brandColor" })
            Assert.Equal(JsonValueKind.Null, saved.GetProperty(field).ValueKind);
    }

    [Fact]
    public async Task The_longest_and_shortest_values_are_accepted()
    {
        using var s = await OwnerAsync();

        foreach (var body in new[]
        {
            Body(name: "ab"),
            Body(name: " " + new string('a', 100) + " ", address: new string('b', 200), phone: new string('1', 32)),
        })
            Assert.Equal(HttpStatusCode.OK, (await s.Client.PutAsJsonAsync(Url, body, Ct)).StatusCode);
    }

    public static TheoryData<string?, string?, string?, string?, string> Invalid() => new()
    {
        { null, null, null, null, NameError },
        { " a ", null, null, null, NameError },
        { new string('a', 101), null, null, null, NameError },
        { "Ime\nDrugo", null, null, null, ControlCharacterError },
        { "Ime\0", null, null, null, ControlCharacterError },
        { "Ime", "Ulica\r\n1", null, null, ControlCharacterError },
        { "Ime", null, "018\t123", null, ControlCharacterError },
        { "Ime", new string('a', 201), null, null, AddressError },
        { "Ime", null, new string('1', 33), null, PhoneError },
        { "Ime", null, null, "#FFF", ColorError },
        { "Ime", null, null, "112233", ColorError },
        { "Ime", null, null, "#11223G", ColorError },
        { "Ime", null, null, "#112233\n", ColorError },
        { "Ime", null, null, " #112233", ColorError },
        { "Ime", null, null, "#11223344", ColorError },
    };

    [Theory]
    [MemberData(nameof(Invalid))]
    public async Task Invalid_settings_are_400_and_change_nothing(
        string? name, string? address, string? phone, string? brandColor, string error)
    {
        using var s = await OwnerAsync();
        var before = await TenantSnapshot.TakeAsync(s);

        var response = await s.Client.PutAsJsonAsync(Url, new { name, address, phone, brandColor }, Ct);

        await AssertErrorAsync(response, HttpStatusCode.BadRequest, error);
        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));
    }

    // ---- who may ----------------------------------------------------------------------

    [Fact]
    public async Task Only_the_owner_reads_or_changes_settings_and_logo()
    {
        using var s = await CreateAsync(fixture);
        using var anonymous = fixture.Factory.CreateClient();
        using var customer = fixture.Factory.CreateClient();
        var registered = await customer.PostAsJsonAsync("/auth/customer/register", new
        {
            firstName = "Test",
            lastName = "Customer",
            email = $"customer-{Guid.NewGuid():N}@tests.local",
            password = "Test123!",
            phoneNumber = "0601234567",
        }, Ct);
        customer.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(
            "Bearer", (await JsonAsync(registered)).GetProperty("accessToken").GetString());
        var before = await TenantSnapshot.TakeAsync(s);

        await AssertRefusedAsync(customer, HttpStatusCode.Forbidden);
        await AssertRefusedAsync(anonymous, HttpStatusCode.Unauthorized);
        // The tablet with a PIN, then the worker's account.
        await AssertRefusedAsync(s.Client, HttpStatusCode.Forbidden);
        s.UseStaffToken();
        await AssertRefusedAsync(s.Client, HttpStatusCode.Forbidden);

        Assert.Equal(before, await TenantSnapshot.TakeAsync(s));
    }

    [Fact]
    public async Task One_tenant_never_reads_or_changes_anothers()
    {
        using var a = await OwnerAsync();
        using var b = await OwnerAsync();
        await b.Client.PutAsJsonAsync(Url, Body(name: "Druga", brandColor: "#222222"), Ct);
        await UploadAsync(b, TestImages.Jpeg(), "image/jpeg");
        var before = await TenantSnapshot.TakeAsync(b);
        var smuggled = $"?tenantId={b.Tenant.Id}&tenantSlug={b.Tenant.Slug}";

        await a.Client.PutAsJsonAsync(Url + smuggled, new
        {
            name = "Prva",
            tenantId = b.Tenant.Id,
            tenantSlug = b.Tenant.Slug,
        }, Ct);
        await UploadAsync(a, TestImages.Png(), "image/png");
        var read = await a.Client.GetFromJsonAsync<JsonElement>(Url + smuggled, Ct);
        using var client = fixture.Factory.CreateClient();
        var ofA = await client.GetByteArrayAsync(PublicLogo(a), Ct);
        var ofB = await client.GetByteArrayAsync(PublicLogo(b), Ct);
        await a.Client.DeleteAsync(LogoUrl + smuggled, Ct);

        Assert.Equal(("Prva", a.Tenant.Slug), (read.GetProperty("name").GetString(), read.GetProperty("slug").GetString()));
        Assert.Equal(TestImages.Png(), ofA);
        Assert.Equal(TestImages.Jpeg(), ofB);
        Assert.Equal(before, await TenantSnapshot.TakeAsync(b));
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync(PublicLogo(a), Ct)).StatusCode);
    }

    // ---- the logo -----------------------------------------------------------------------

    public static TheoryData<string> Formats() => ["image/png", "image/jpeg", "image/webp"];

    [Theory]
    [MemberData(nameof(Formats))]
    public async Task A_logo_is_served_as_it_was_uploaded(string type)
    {
        using var s = await OwnerAsync();
        var bytes = type switch
        {
            "image/png" => TestImages.Png(),
            "image/jpeg" => TestImages.Jpeg(),
            _ => TestImages.WebP(),
        };
        var version = await UploadAsync(s, bytes, type);
        using var client = fixture.Factory.CreateClient();

        var response = await client.GetAsync($"{PublicLogo(s)}?v={version}", Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(bytes, await response.Content.ReadAsByteArrayAsync(Ct));
        Assert.Equal(type, response.Content.Headers.ContentType!.ToString());
        Assert.Equal(["nosniff"], response.Headers.GetValues("X-Content-Type-Options"));
        Assert.Equal($"\"{version}\"", response.Headers.ETag!.Tag);
        Assert.False(response.Headers.Contains("Cross-Origin-Resource-Policy"));
        var settings = await s.Client.GetFromJsonAsync<JsonElement>(Url, Ct);
        var tenant = await client.GetFromJsonAsync<JsonElement>($"/tenants/by-slug/{s.Tenant.Slug}", Ct);
        Assert.Equal(version, settings.GetProperty("logoVersion").GetString());
        Assert.Equal(version, tenant.GetProperty("logoVersion").GetString());
    }

    public static TheoryData<string, string?> Forged()
    {
        const string svg = "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";
        const string html = "<!DOCTYPE html><html><script>alert(1)</script></html>";
        var png = Convert.ToBase64String(TestImages.Png());
        string Text(string value) => Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(value));

        return new()
        {
            { Text(svg), "image/svg+xml" },
            { Text(svg), "image/png" },
            { Text(html), "image/png" },
            { Text(html), "image/jpeg" },
            { Text("RIFF0000WAVEfmt "), "image/webp" },
            { Convert.ToBase64String(TestImages.Png()[..7]), "image/png" },
            { "", "image/png" },
            { Convert.ToBase64String(TestImages.Jpeg()), "image/png" },
            { png, "text/html" },
            { png, "image/svg+xml" },
            { png, "application/octet-stream" },
            { png, null },
        };
    }

    [Theory]
    [MemberData(nameof(Forged))]
    public async Task What_is_not_the_declared_image_is_400_and_not_stored(string base64, string? type)
    {
        using var s = await OwnerAsync();

        var response = await s.Client.PutAsync(
            LogoUrl, TestImages.Content(Convert.FromBase64String(base64), type), Ct);

        await AssertErrorAsync(response, HttpStatusCode.BadRequest, LogoTypeError);
        Assert.Empty(await LogosAsync(s));
    }

    [Theory]
    [InlineData(MaxLogoBytes, true, HttpStatusCode.OK)]
    [InlineData(MaxLogoBytes, false, HttpStatusCode.OK)]
    [InlineData(MaxLogoBytes + 1, true, HttpStatusCode.RequestEntityTooLarge)]
    [InlineData(MaxLogoBytes + 1, false, HttpStatusCode.RequestEntityTooLarge)]
    [InlineData(5 * 1024 * 1024, false, HttpStatusCode.RequestEntityTooLarge)]
    public async Task The_limit_holds_with_and_without_a_length(int size, bool announced, HttpStatusCode expected)
    {
        using var s = await OwnerAsync();
        var bytes = TestImages.Png(size);
        HttpContent content = announced ? new ByteArrayContent(bytes) : new UnknownLengthContent(bytes);
        content.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        Assert.Equal(announced, content.Headers.ContentLength is not null);

        var response = await s.Client.PutAsync(LogoUrl, content, Ct);

        if (expected == HttpStatusCode.OK)
        {
            Assert.Equal(expected, response.StatusCode);
            Assert.Equal(bytes, Assert.Single(await LogosAsync(s)).Data);
            return;
        }

        await AssertErrorAsync(response, expected, LogoSizeError);
        Assert.Empty(await LogosAsync(s));
    }

    [Fact]
    public async Task A_new_logo_has_a_new_version_and_a_deleted_one_is_gone()
    {
        using var s = await OwnerAsync();
        using var client = fixture.Factory.CreateClient();

        var first = await UploadAsync(s, TestImages.Png(fill: 1), "image/png");
        var second = await UploadAsync(s, TestImages.Png(fill: 2), "image/png");
        var served = await client.GetByteArrayAsync(PublicLogo(s), Ct);

        Assert.NotEqual(first, second);
        Assert.Equal(TestImages.Png(fill: 2), served);
        Assert.Single(await LogosAsync(s));
        for (var i = 0; i < 2; i++)
            Assert.Equal(HttpStatusCode.NoContent, (await s.Client.DeleteAsync(LogoUrl, Ct)).StatusCode);
        Assert.Empty(await LogosAsync(s));
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"{PublicLogo(s)}?v={second}", Ct)).StatusCode);
        var tenant = await client.GetFromJsonAsync<JsonElement>($"/tenants/by-slug/{s.Tenant.Slug}", Ct);
        Assert.Equal(JsonValueKind.Null, tenant.GetProperty("logoVersion").ValueKind);
    }

    [Fact]
    public async Task Only_the_current_version_is_cached_for_long_and_an_etag_gets_304()
    {
        using var s = await OwnerAsync();
        var old = await UploadAsync(s, TestImages.Png(fill: 1), "image/png");
        var current = await UploadAsync(s, TestImages.Png(fill: 2), "image/png");
        using var client = fixture.Factory.CreateClient();

        foreach (var (query, maxAge) in new[] { ($"?v={current}", 31536000), ($"?v={old}", 60), ("?v=x", 60), ("", 60) })
        {
            var response = await client.GetAsync(PublicLogo(s) + query, Ct);

            Assert.Equal(TimeSpan.FromSeconds(maxAge), response.Headers.CacheControl!.MaxAge);
        }

        foreach (var (etag, expected) in new[] { (current, HttpStatusCode.NotModified), (old, HttpStatusCode.OK) })
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, PublicLogo(s));
            request.Headers.IfNoneMatch.Add(new EntityTagHeaderValue($"\"{etag}\""));
            using var response = await client.SendAsync(request, Ct);

            Assert.Equal(expected, response.StatusCode);
            Assert.Equal(expected == HttpStatusCode.OK, (await response.Content.ReadAsByteArrayAsync(Ct)).Length > 0);
        }
    }

    [Theory]
    [InlineData("\"{current}\"")]
    [InlineData("W/\"{current}\"")]
    [InlineData("\"{old}\", \"{current}\"")]
    [InlineData("\"x\", W/\"{current}\"")]
    [InlineData("*")]
    public async Task A_304_for_the_logo_does_not_read_the_image(string ifNoneMatch)
    {
        var commands = new LogoCommands();
        using var factory = WithInterceptor(commands);
        using var s = await OwnerAsync();
        var old = await UploadAsync(s, TestImages.Png(fill: 1), "image/png");
        var current = await UploadAsync(s, TestImages.Png(fill: 2), "image/png");
        using var client = factory.CreateClient();

        foreach (var (query, maxAge) in new[] { ($"?v={current}", 31536000), ("", 60) })
        {
            var full = await client.GetAsync(PublicLogo(s) + query, Ct);
            commands.Texts.Clear();
            using var request = new HttpRequestMessage(HttpMethod.Get, PublicLogo(s) + query);
            request.Headers.TryAddWithoutValidation(
                "If-None-Match", ifNoneMatch.Replace("{current}", current).Replace("{old}", old));
            using var response = await client.SendAsync(request, Ct);

            Assert.Equal(HttpStatusCode.NotModified, response.StatusCode);
            Assert.Empty(await response.Content.ReadAsByteArrayAsync(Ct));
            Assert.Equal($"\"{current}\"", response.Headers.ETag!.ToString());
            Assert.Equal(TimeSpan.FromSeconds(maxAge), response.Headers.CacheControl!.MaxAge);
            Assert.Equal(full.Headers.CacheControl!.ToString(), response.Headers.CacheControl.ToString());
            Assert.Equal(["nosniff"], response.Headers.GetValues("X-Content-Type-Options"));
            Assert.Equal(
                ["Cache-Control", "ETag", "X-Content-Type-Options"],
                response.Headers.Concat(response.Content.Headers).Select(h => h.Key)
                    .Where(k => k != "Content-Length").Order(StringComparer.Ordinal));
            Assert.NotEmpty(commands.Texts);
            Assert.DoesNotContain(commands.Texts, text => text.Contains("\"Data\""));
        }
    }

    // Replaced after the version was read and before the image is: the answer is the new
    // image under its own version.
    [Fact]
    public async Task A_logo_replaced_while_it_is_served_keeps_bytes_and_version_together()
    {
        var commands = new LogoCommands();
        using var factory = WithInterceptor(commands);
        using var s = await OwnerAsync();
        var old = await UploadAsync(s, TestImages.Png(fill: 1), "image/png");
        using var client = factory.CreateClient();
        string? current = null;
        commands.BeforeImage = async () => current = await UploadAsync(s, TestImages.Png(fill: 2), "image/png");

        var response = await client.GetAsync($"{PublicLogo(s)}?v={old}", Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(TestImages.Png(fill: 2), await response.Content.ReadAsByteArrayAsync(Ct));
        Assert.Equal($"\"{current}\"", response.Headers.ETag!.Tag);
        Assert.Equal(TimeSpan.FromSeconds(60), response.Headers.CacheControl!.MaxAge);
    }

    private WebApplicationFactory<Program> WithInterceptor(LogoCommands commands) =>
        fixture.Factory.WithWebHostBuilder(b => b.ConfigureTestServices(
            x => x.ConfigureDbContext<AppDbContext>(o => o.AddInterceptors(commands))));

    // The queries of the logo table, with a change to run before the first that reads the image.
    private sealed class LogoCommands : DbCommandInterceptor
    {
        public ConcurrentQueue<string> Texts { get; } = new();

        public Func<Task>? BeforeImage { get; set; }

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("\"TenantLogos\"", StringComparison.Ordinal))
            {
                Texts.Enqueue(command.CommandText);
                if (BeforeImage is { } change && command.CommandText.Contains("\"Data\"", StringComparison.Ordinal))
                {
                    BeforeImage = null;
                    await change();
                }
            }

            return result;
        }
    }

    [Fact]
    public async Task An_unknown_wash_and_one_without_a_logo_get_the_same_404()
    {
        using var s = await OwnerAsync();
        using var inactive = await OwnerAsync();
        await UploadAsync(inactive, TestImages.Png(), "image/png");
        await inactive.ExecuteAsync(db => db.Tenants.Single(t => t.Id == inactive.Tenant.Id).IsActive = false);
        using var client = fixture.Factory.CreateClient();

        var answers = new List<string>();
        foreach (var url in new[] { PublicLogo(s), "/tenants/by-slug/no-such-wash/logo", PublicLogo(inactive) })
        {
            var response = await client.GetAsync(url, Ct);
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            var body = await JsonAsync(response);
            answers.Add(string.Join(",", body.EnumerateObject().Where(p => p.Name != "traceId")));
        }

        Assert.Single(answers.Distinct());
    }

    [Fact]
    public async Task Parallel_uploads_and_deletes_do_not_fail()
    {
        using var s = await OwnerAsync();
        var images = Enumerable.Range(1, 8).Select(i => TestImages.Png(fill: (byte)i)).ToList();

        // Twice: the first round inserts the row, the second changes it.
        for (var round = 0; round < 2; round++)
        {
            var responses = await Task.WhenAll(images.Select(
                b => s.Client.PutAsync(LogoUrl, TestImages.Content(b, "image/png"), Ct)));

            Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
            var stored = Assert.Single(await LogosAsync(s));
            Assert.Contains(images, b => b.SequenceEqual(stored.Data));
        }

        var mixed = await Task.WhenAll(images.Select((b, i) => i % 2 == 0
            ? s.Client.DeleteAsync(LogoUrl, Ct)
            : s.Client.PutAsync(LogoUrl, TestImages.Content(b, "image/png"), Ct)));

        Assert.All(mixed, r => Assert.True(r.IsSuccessStatusCode, $"{(int)r.StatusCode}"));
    }

    // ---- history ------------------------------------------------------------------------

    [Fact]
    public async Task Every_change_has_one_audit_row_without_the_phone_or_the_image()
    {
        using var s = await OwnerAsync();
        var body = new { name = "Nova", address = "Ulica 1", phone = "018555666", brandColor = "#112233" };
        var week = Enumerable.Range(1, 7).Select(day => new { day, opensAt = "09:00", closesAt = "17:00" }).ToArray();

        // Each request twice: a repeated save changes nothing.
        for (var i = 0; i < 2; i++)
            await s.Client.PutAsJsonAsync(Url, body, Ct);
        for (var i = 0; i < 2; i++)
            await UploadAsync(s, TestImages.Png(), "image/png");
        for (var i = 0; i < 2; i++)
            await s.Client.DeleteAsync(LogoUrl, Ct);
        for (var i = 0; i < 2; i++)
            await s.Client.PutAsJsonAsync("/tenant/opening-hours", week, Ct);

        var rows = await s.AuditAsync();
        Assert.Equal(
            ["tenant.address", "tenant.brand_color", "tenant.logo", "tenant.logo", "tenant.name",
                "tenant.opening_hours", "tenant.phone"],
            rows.Select(r => r.Action).Order(StringComparer.Ordinal));
        Assert.All(rows, r =>
        {
            Assert.Equal((nameof(Tenant), s.Tenant.Id), (r.EntityType, r.EntityId));
            Assert.Equal(s.UserId, r.ActorUserId);
            Assert.Null(r.ActorWorkerId);
            Assert.True((r.OldValue + r.NewValue).Length < 1500);
            Assert.DoesNotContain("018555666", r.OldValue + r.NewValue);
        });
        var today = TimeZoneInfo.ConvertTimeFromUtc(
            DateTime.UtcNow, TimeZoneInfo.FindSystemTimeZoneById("Europe/Belgrade"));
        var list = await s.Client.GetAsync($"/audit?date={today:yyyy-MM-dd}", Ct);
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);
    }

    // ---- email --------------------------------------------------------------------------

    [Fact]
    public async Task A_booking_email_carries_the_new_data()
    {
        using var factory = MovableClock.BeforeTestBookings().Factory(fixture);
        using var s = await OwnerAsync(factory);
        var name = $"Kod <Pere> & \"Sina\" {Guid.NewGuid():N}";
        await s.Client.PutAsJsonAsync(Url, Body(name: name, address: "Nova 5", phone: "018 777"), Ct);

        var response = await s.Client.PostAsJsonAsync("/reservations", new
        {
            tenantSlug = s.Tenant.Slug,
            serviceId = s.Service.Id,
            bayId = s.Bay.Id,
            startsAt = "2030-01-15T09:00:00Z",
            customerName = "Test Customer",
            customerPhone = "06" + Random.Shared.Next(10_000_000, 100_000_000),
            customerEmail = "customer@tests.local",
        }, Ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var email = Assert.Single(fixture.Email.Sent, e => e.TenantName == name);
        Assert.Equal(("Nova 5", "018 777"), (email.TenantAddress, email.TenantPhone));
    }

    [Fact]
    public async Task The_washs_data_is_encoded_in_the_email()
    {
        using var handler = new CapturingHandler();
        var service = new ResendEmailService(
            handler, new ConfigurationBuilder().Build(), NullLogger<ResendEmailService>.Instance);

        await service.SendBookingConfirmationAsync(new BookingConfirmationEmail(
            "kupac@tests.local", "Kupac", "Pranje", 1000, null, DateTime.UtcNow,
            "<b>\"A\" & 'B'</b>", "<i>&", "\"<0>"), Ct);

        var html = JsonDocument.Parse(handler.Sent!).RootElement.GetProperty("html").GetString()!;
        Assert.Contains("&lt;b&gt;&quot;A&quot; &amp; &#39;B&#39;&lt;/b&gt;", html);
        Assert.Contains("&lt;i&gt;&amp;", html);
        Assert.Contains("&quot;&lt;0&gt;", html);
        Assert.DoesNotContain("<b>", html);
    }

    // ---- helpers ------------------------------------------------------------------------

    // Signed in with the account, not with a PIN.
    private async Task<WashScenario> OwnerAsync(WebApplicationFactory<Program>? factory = null)
    {
        var scenario = await CreateAsync(fixture, factory, role: "Owner");
        scenario.UseStaffToken();
        return scenario;
    }

    private static object Body(
        string name = "Perionica", string? address = null, string? phone = null, string? brandColor = null) =>
        new { name, address, phone, brandColor };

    private static (string?, string?, string?, string?, string?) Values(JsonElement json) => (
        json.GetProperty("name").GetString(),
        json.GetProperty("slug").GetString(),
        json.GetProperty("address").GetString(),
        json.GetProperty("phone").GetString(),
        json.GetProperty("brandColor").GetString());

    private static async Task<string> UploadAsync(WashScenario s, byte[] bytes, string type)
    {
        var response = await s.Client.PutAsync(LogoUrl, TestImages.Content(bytes, type), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await JsonAsync(response)).GetProperty("logoVersion").GetString()!;
    }

    private static Task<List<TenantLogo>> LogosAsync(WashScenario s) => s.QueryAsync(db =>
        db.TenantLogos.IgnoreQueryFilters().Where(l => l.TenantId == s.Tenant.Id).ToListAsync(Ct));

    private static async Task AssertRefusedAsync(HttpClient client, HttpStatusCode expected)
    {
        Assert.Equal(expected, (await client.GetAsync(Url, Ct)).StatusCode);
        Assert.Equal(expected, (await client.PutAsJsonAsync(Url, Body(name: "Uljez"), Ct)).StatusCode);
        Assert.Equal(
            expected,
            (await client.PutAsync(LogoUrl, TestImages.Content(TestImages.Png(), "image/png"), Ct)).StatusCode);
        Assert.Equal(expected, (await client.DeleteAsync(LogoUrl, Ct)).StatusCode);
    }

    // A body that does not say how long it is, as a chunked request.
    private sealed class UnknownLengthContent(byte[] bytes) : HttpContent
    {
        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
            stream.WriteAsync(bytes).AsTask();

        protected override bool TryComputeLength(out long length)
        {
            length = 0;
            return false;
        }
    }

    private sealed class CapturingHandler : HttpMessageHandler, IHttpClientFactory
    {
        public string? Sent { get; private set; }

        public HttpClient CreateClient(string name) =>
            new(this, disposeHandler: false) { BaseAddress = new Uri("https://resend.invalid/") };

        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Sent = await request.Content!.ReadAsStringAsync(cancellationToken);
            return new HttpResponseMessage(HttpStatusCode.OK);
        }
    }
}
