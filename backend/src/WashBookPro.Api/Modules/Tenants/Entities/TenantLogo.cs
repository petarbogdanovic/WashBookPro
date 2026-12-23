using WashBookPro.Api.Common.Persistence;

namespace WashBookPro.Api.Modules.Tenants.Entities;

// The logo of a tenant, at most one. A table of its own, so that reading a tenant
// never loads the bytes.
public class TenantLogo : ITenantScoped
{
    public Guid TenantId { get; set; }
    public byte[] Data { get; set; } = [];
    public string ContentType { get; set; } = string.Empty;
    // A hash of the bytes: the ETag, and the "v" of the public address.
    public string Version { get; set; } = string.Empty;
}
