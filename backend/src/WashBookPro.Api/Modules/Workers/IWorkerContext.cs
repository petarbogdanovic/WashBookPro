namespace WashBookPro.Api.Modules.Workers;

// The worker who entered a PIN on the tablet. Null for any token without the claim.
public interface IWorkerContext
{
    Guid? WorkerId { get; }
}
