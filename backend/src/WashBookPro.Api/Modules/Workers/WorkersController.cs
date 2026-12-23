using System.Data;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Workers.Dtos;
using WashBookPro.Api.Modules.Workers.Entities;

namespace WashBookPro.Api.Modules.Workers;

// Owner management of workers and their PINs (ADR-032). No delete: a worker is
// deactivated, so history keeps pointing at a person.
[ApiController]
[Route("workers")]
[Authorize(Roles = "Owner")]
public class WorkersController(AppDbContext db, ITenantContext tenantContext, TimeProvider timeProvider)
    : ControllerBase
{
    private const string NameError = "Ime je obavezno i može imati najviše 60 znakova.";
    private const string DuplicateNameError = "Već postoji aktivan radnik sa tim imenom.";

    [HttpGet]
    public async Task<IActionResult> GetAll()
    {
        var workers = await db.Workers
            .AsNoTracking()
            .OrderByDescending(w => w.IsActive)
            .ThenBy(w => w.Name)
            .ToListAsync();

        return Ok(workers.Select(ToResponse));
    }

    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateWorkerRequest req)
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();

        var name = req.Name?.Trim() ?? string.Empty;
        if (!IsValidName(name)) return BadRequest(new { error = NameError });
        if (!WorkerPin.IsValid(req.Pin)) return BadRequest(new { error = WorkerPin.FormatError });

        await using var transaction = await BeginNameChangeAsync(tenantId);
        if (transaction is null) return Unauthorized();
        if (await IsNameTakenAsync(name, exceptId: null))
            return Conflict(new { error = DuplicateNameError });

        var worker = new Worker
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            Name = name,
            PinHash = WorkerPin.Hash(req.Pin!),
            IsActive = true,
            CreatedAt = timeProvider.GetUtcNow(),
        };

        db.Workers.Add(worker);
        await db.SaveChangesAsync();
        await transaction.CommitAsync();

        return StatusCode(StatusCodes.Status201Created, ToResponse(worker));
    }

    [HttpPatch("{id:guid}")]
    public async Task<IActionResult> Update(Guid id, [FromBody] UpdateWorkerRequest req)
    {
        if (tenantContext.TenantId is not { } tenantId) return Unauthorized();

        var name = req.Name?.Trim();
        if (name is not null && !IsValidName(name)) return BadRequest(new { error = NameError });

        await using var transaction = await BeginNameChangeAsync(tenantId);
        if (transaction is null) return Unauthorized();
        var worker = await db.Workers.FirstOrDefaultAsync(w => w.Id == id && w.TenantId == tenantId);
        if (worker is null) return NotFound();

        worker.Name = name ?? worker.Name;
        worker.IsActive = req.IsActive ?? worker.IsActive;

        // Only active names have to be unique, so reactivating is checked too.
        if (worker.IsActive && await IsNameTakenAsync(worker.Name, worker.Id))
            return Conflict(new { error = DuplicateNameError });

        await db.SaveChangesAsync();
        await transaction.CommitAsync();

        return Ok(ToResponse(worker));
    }

    [HttpPut("{id:guid}/pin")]
    public async Task<IActionResult> SetPin(Guid id, [FromBody] SetPinRequest req)
    {
        var tenantId = tenantContext.TenantId;

        if (!WorkerPin.IsValid(req.Pin)) return BadRequest(new { error = WorkerPin.FormatError });

        // One unconditional UPDATE, not load-and-save: a parallel /terminal/session
        // may lock the worker in between, and change tracking would then see no
        // change in the lock columns and leave the lockout in place.
        var pinHash = WorkerPin.Hash(req.Pin!);
        var updated = await db.Workers
            .Where(w => w.Id == id && w.TenantId == tenantId)
            .ExecuteUpdateAsync(set => set
                .SetProperty(w => w.PinHash, pinHash)
                .SetProperty(w => w.FailedPinAttempts, 0)
                .SetProperty(w => w.TotalFailedPinAttempts, 0)
                .SetProperty(w => w.LastFailedPinAt, (DateTimeOffset?)null)
                .SetProperty(w => w.LockedUntil, (DateTimeOffset?)null)
                .SetProperty(w => w.LockoutCount, 0));

        return updated == 0 ? NotFound() : NoContent();
    }

    // Serializes name checks and writes per tenant, so two parallel requests cannot
    // both pass the duplicate check. NO KEY UPDATE does not block inserts that only
    // reference the tenant through a foreign key.
    // Null when the token's tenant does not exist: there is no row to lock.
    private async Task<Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction?> BeginNameChangeAsync(Guid tenantId)
    {
        var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);
        var locked = await db.Database
            .SqlQuery<Guid>($"""SELECT "Id" AS "Value" FROM "Tenants" WHERE "Id" = {tenantId} FOR NO KEY UPDATE""")
            .ToListAsync();
        if (locked.Count > 0) return transaction;

        await transaction.DisposeAsync();
        return null;
    }

    private Task<bool> IsNameTakenAsync(string name, Guid? exceptId) =>
        db.Workers.AnyAsync(w => w.IsActive && w.Id != exceptId && w.Name.ToLower() == name.ToLower());

    private static bool IsValidName(string name) => name.Length is > 0 and <= Worker.NameMaxLength;

    private WorkerResponse ToResponse(Worker w) =>
        new(w.Id, w.Name, w.IsActive, w.IsLockedAt(timeProvider.GetUtcNow()));
}
