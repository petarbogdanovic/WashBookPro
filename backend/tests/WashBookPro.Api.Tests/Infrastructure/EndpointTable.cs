namespace WashBookPro.Api.Tests.Infrastructure;

public enum Caller
{
    Anonymous,
    Customer,
    Worker,
    Owner,

    // Tablet token from POST /terminal/session: role Worker plus worker_id.
    Terminal,
}

// Which record the {id} of a route names.
public enum Resource { None, Service, Bay, Worker, Reservation, Wash }

// Ids of one tenant's records, for requests that have to point at real data.
public sealed record Targets(Guid Service, Guid Bay, Guid Worker, Guid Reservation, Guid Wash);

// One row per endpoint of the API. Allowed lists who gets past authorization; NeedsPin
// lists those among them who are then told to enter a PIN. Body is a request that is
// accepted from the tenant that owns the targets, when they are in the state the endpoint
// acts on; RolesTests asserts that for every staff endpoint.
public sealed record ApiEndpoint(
    string Method,
    string Route,
    Caller[] Allowed,
    Resource Id = Resource.None,
    string Query = "",
    Func<Targets, object>? Body = null,
    Caller[]? NeedsPin = null)
{
    public string Key => $"{Method} {Route}";

    // The route with real values in its placeholders. The date is a past one, so a
    // cash count can be saved for it.
    public string PathFor(Guid id) => Route.Replace("{id}", id.ToString()).Replace("{date}", "2020-01-15");
}

// Adding an endpoint to the API fails RolesTests until it gets a row here.
public static class EndpointTable
{
    private static readonly Caller[] Public =
        [Caller.Anonymous, Caller.Customer, Caller.Worker, Caller.Owner, Caller.Terminal];
    private static readonly Caller[] Staff = [Caller.Worker, Caller.Owner, Caller.Terminal];
    private static readonly Caller[] OwnerOnly = [Caller.Owner];
    private static readonly Caller[] CustomerOnly = [Caller.Customer];

    private const string Date = "?date=2030-01-15";

    // Endpoints of the framework, not of the application.
    public static readonly string[] FrameworkRoutePrefixes = ["/health", "/openapi", "/scalar"];

    public static readonly ApiEndpoint[] All =
    [
        // ---- public -----------------------------------------------------------------
        new("GET", "/availability", Public),
        new("GET", "/bays/public", Public),
        new("GET", "/services", Public),
        new("GET", "/tenants", Public),
        new("GET", "/tenants/by-slug/{slug}", Public),
        new("GET", "/tenants/by-slug/{slug}/logo", Public),
        new("POST", "/reservations", Public),
        new("POST", "/auth/login", Public),
        new("POST", "/auth/refresh", Public),
        new("POST", "/auth/logout", Public),
        new("POST", "/auth/customer/register", Public),
        new("POST", "/auth/customer/login", Public),
        new("POST", "/auth/customer/refresh", Public),
        new("GET", "/auth/google", Public),
        new("GET", "/auth/google/complete", Public),

        // ---- customer account -------------------------------------------------------
        new("GET", "/auth/customer/me", CustomerOnly),
        new("PUT", "/auth/customer/me", CustomerOnly),
        new("PUT", "/auth/customer/me/email", CustomerOnly),
        new("PUT", "/auth/customer/me/password", CustomerOnly),

        // ---- reservations -----------------------------------------------------------
        new("GET", "/reservations", Staff, Query: Date),
        new("GET", "/reservations/stats", OwnerOnly, Query: Date),
        new("POST", "/reservations/walk-in", Staff, Body: t => new
        {
            serviceId = t.Service,
            bayId = t.Bay,
            startsAt = "2030-01-15T15:00:00Z",
            customerName = "Intruder",
            customerPhone = "0600000001",
        }),
        new("PATCH", "/reservations/{id}/status", Staff, Resource.Reservation, Body: _ => new { status = 4 }),
        new("DELETE", "/reservations/{id}", Staff, Resource.Reservation),
        new("POST", "/reservations/{id}/no-show", Staff, Resource.Reservation),

        // ---- bays and services ------------------------------------------------------
        new("GET", "/bays", OwnerOnly),
        new("POST", "/bays", OwnerOnly, Body: _ => new { name = "Intruder bay" }),
        new("PATCH", "/bays/{id}", OwnerOnly, Resource.Bay, Body: _ => new { name = "Taken", isActive = false }),
        new("DELETE", "/bays/{id}", OwnerOnly, Resource.Bay),
        new("GET", "/services/manage", OwnerOnly),
        new("POST", "/services", OwnerOnly, Body: _ => new
        {
            name = "Intruder service",
            vehicleCategory = "Car",
            serviceType = "Basic",
            durationMinutes = 30,
            priceRsd = 100,
        }),
        new("PATCH", "/services/{id}", OwnerOnly, Resource.Service, Body: _ => new { name = "Taken", priceRsd = 1 }),
        new("DELETE", "/services/{id}", OwnerOnly, Resource.Service),

        // ---- opening hours ----------------------------------------------------------
        new("GET", "/tenant/opening-hours", OwnerOnly),
        new("PUT", "/tenant/opening-hours", OwnerOnly, Body: _ => Enumerable.Range(1, 7)
            .Select(day => new { day, opensAt = "09:00", closesAt = "17:00" })
            .ToArray()),

        // ---- wash settings and logo -------------------------------------------------
        new("GET", "/tenant/settings", OwnerOnly),
        new("PUT", "/tenant/settings", OwnerOnly,
            Body: _ => new { name = "Taken", address = "Nova 1", phone = "018 1", brandColor = "#112233" }),
        new("PUT", "/tenant/logo", OwnerOnly, Body: _ => TestImages.Content(TestImages.Png(), "image/png")),
        new("DELETE", "/tenant/logo", OwnerOnly),

        // ---- daily report, cash count and audit ---------------------------------------
        new("GET", "/reports/daily", OwnerOnly, Query: Date),
        new("PUT", "/reports/daily/{date}/cash", OwnerOnly,
            Body: _ => new { openingCashRsd = 5000, countedCashRsd = 6000 }),
        new("GET", "/audit", OwnerOnly, Query: Date),

        // ---- workers and the terminal -----------------------------------------------
        new("GET", "/workers", OwnerOnly),
        new("POST", "/workers", OwnerOnly, Body: _ => new { name = "Intruder", pin = "1234" }),
        new("PATCH", "/workers/{id}", OwnerOnly, Resource.Worker, Body: _ => new { name = "Taken", isActive = false }),
        new("PUT", "/workers/{id}/pin", OwnerOnly, Resource.Worker, Body: _ => new { pin = "9999" }),
        new("GET", "/terminal/workers", Staff),
        new("POST", "/terminal/session", Staff, Body: t => new { workerId = t.Worker, pin = WashScenario.Pin }),

        // ---- washes -----------------------------------------------------------------
        new("GET", "/washes", Staff, Query: Date),
        new("POST", "/washes", Staff, NeedsPin: [Caller.Worker, Caller.Owner], Body: t => new
        {
            id = Guid.NewGuid(),
            bayId = t.Bay,
            serviceId = t.Service,
            plateNumber = "BG999ZZ",
        }),
        new("POST", "/washes/{id}/complete", Staff, Resource.Wash, NeedsPin: [Caller.Worker, Caller.Owner],
            Body: _ => new { paymentMethod = 0, priceRsd = 1000 }),
        new("POST", "/washes/{id}/extras", Staff, Resource.Wash, NeedsPin: [Caller.Worker, Caller.Owner],
            Body: t => new { id = Guid.NewGuid(), serviceId = t.Service }),
        new("PATCH", "/washes/{id}", Staff, Resource.Wash, NeedsPin: [Caller.Worker],
            Body: _ => new { paymentMethod = 1, priceRsd = 1, reason = "Intrusion" }),
        // [Authorize] admits any staff; the controller admits the owner's account only.
        new("POST", "/washes/{id}/void", OwnerOnly, Resource.Wash, Body: _ => new { reason = "Intrusion" }),
    ];

    public static ApiEndpoint Find(string key) => All.Single(e => e.Key == key);

    public static bool IsPublic(this ApiEndpoint endpoint) => endpoint.Allowed.Contains(Caller.Anonymous);
}
