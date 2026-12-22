namespace WashBookPro.Api.Modules.Workers;

public class HttpContextWorkerContext : IWorkerContext
{
    public const string ClaimType = "worker_id";

    public Guid? WorkerId { get; }

    public HttpContextWorkerContext(IHttpContextAccessor httpContextAccessor)
    {
        var claim = httpContextAccessor.HttpContext?.User.FindFirst(ClaimType);
        if (claim is not null && Guid.TryParse(claim.Value, out var id))
            WorkerId = id;
    }
}
