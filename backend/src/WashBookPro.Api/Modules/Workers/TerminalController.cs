using System.Data;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Common.Extensions;
using WashBookPro.Api.Common.Persistence;
using WashBookPro.Api.Modules.Auth.Services;
using WashBookPro.Api.Modules.Washes;
using WashBookPro.Api.Modules.Workers.Entities;
using WashBookPro.Api.Modules.Workers.Dtos;

namespace WashBookPro.Api.Modules.Workers;

// The shared tablet (ADR-032): signed in with a staff account, each person picks
// their circle and types a PIN.
[ApiController]
[Route("terminal")]
[Authorize(Roles = "Worker,Owner")]
public class TerminalController(
    AppDbContext db,
    ITenantContext tenantContext,
    IAuthService authService,
    IAuditWriter audit,
    TimeProvider timeProvider) : ControllerBase
{
    private const string WrongPinError = "Pogrešan PIN.";
    private const string LockedError = "Previše pogrešnih pokušaja. Sačekajte pa pokušajte ponovo.";
    private const string WorkerNotFoundError = "Radnik nije pronađen.";

    [HttpGet("workers")]
    public async Task<IActionResult> GetWorkers()
    {
        var workers = await db.Workers
            .Where(w => w.IsActive)
            .OrderBy(w => w.Name)
            .Select(w => new TerminalWorkerResponse(w.Id, w.Name))
            .ToListAsync();

        return Ok(workers);
    }

    // Wrong PIN is 403, not 401: the web client answers 401 by refreshing the token
    // and repeating the request, which would count one mistake twice.
    [HttpPost("session")]
    [EnableRateLimiting(RateLimitingExtensions.TerminalSessionPolicy)]
    public async Task<IActionResult> CreateSession([FromBody] TerminalSessionRequest req)
    {
        if (tenantContext.TenantId is not { } tenantId
            || !Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId))
            return Unauthorized();

        // A malformed PIN cannot be right, so it is not counted as an attempt.
        if (!WorkerPin.IsValid(req.Pin)) return BadRequest(new { error = WorkerPin.FormatError });

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        // FOR UPDATE on the worker row serializes attempts: without it parallel
        // guesses read the same counter and are counted once. Nothing has loaded
        // this worker before, so EF materializes the row as it is after the lock.
        var worker = await db.Workers
            .FromSqlInterpolated(
                $"""SELECT * FROM "Workers" WHERE "Id" = {req.WorkerId} AND "TenantId" = {tenantId} FOR UPDATE""")
            .FirstOrDefaultAsync();
        if (worker is not { IsActive: true }) return NotFound(new { error = WorkerNotFoundError });

        var now = timeProvider.GetUtcNow();
        if (worker.IsLockedAt(now)) return Locked(worker.LockedUntil!.Value - now);

        // A full count without a running lockout means it is over: attempts start again.
        if (worker.FailedPinAttempts >= WorkerPin.MaxFailedAttempts) worker.FailedPinAttempts = 0;

        var correct = WorkerPin.Verify(req.Pin!, worker.PinHash);
        if (correct)
        {
            worker.FailedPinAttempts = 0;
            if (worker.LockedUntil <= now - WorkerPin.LockoutMemory) worker.LockoutCount = 0;
            if (worker.LastFailedPinAt <= now - WorkerPin.FailedAttemptMemory) worker.TotalFailedPinAttempts = 0;
        }
        else
        {
            worker.FailedPinAttempts++;
            worker.TotalFailedPinAttempts++;
            worker.LastFailedPinAt = ToMicroseconds(now);

            if (AttemptsLeft(worker) <= 0)
            {
                worker.LockedUntil = ToMicroseconds(now + WorkerPin.LockDuration(++worker.LockoutCount));
                worker.TotalFailedPinAttempts = 0;
                // Locked by the total in the middle of a run: the run is over too, so all
                // attempts are there again after the lockout.
                if (worker.FailedPinAttempts < WorkerPin.MaxFailedAttempts) worker.FailedPinAttempts = 0;

                // One row per lockout: later attempts return above, under the same row lock.
                audit.Add(
                    nameof(Worker),
                    worker.Id,
                    "worker.locked",
                    oldValue: null,
                    newValue: new { worker.LockedUntil, worker.LockoutCount },
                    asAccount: true);
            }
        }

        // Before any response: a failed attempt has to stay counted.
        await db.SaveChangesAsync();
        await transaction.CommitAsync();

        if (!correct)
        {
            return worker.IsLockedAt(now)
                ? Locked(worker.LockedUntil!.Value - now)
                : StatusCode(StatusCodes.Status403Forbidden, new
                {
                    error = WrongPinError,
                    attemptsLeft = AttemptsLeft(worker),
                });
        }

        var (token, expiresAt) = authService.CreateTerminalToken(userId, tenantId, worker.Id);
        return Ok(new TerminalSessionResponse(token, expiresAt, new TerminalWorkerResponse(worker.Id, worker.Name)));
    }

    // What is left before either count locks.
    private static int AttemptsLeft(Worker worker) => Math.Min(
        WorkerPin.MaxFailedAttempts - worker.FailedPinAttempts,
        WorkerPin.MaxTotalFailedAttempts - worker.TotalFailedPinAttempts);

    // Postgres keeps microseconds; anything finer would make the audit row differ.
    private static DateTimeOffset ToMicroseconds(DateTimeOffset value) =>
        value.AddTicks(-(value.Ticks % TimeSpan.TicksPerMicrosecond));

    private ObjectResult Locked(TimeSpan remaining) =>
        StatusCode(StatusCodes.Status429TooManyRequests, new
        {
            error = LockedError,
            locked = true,
            retryAfterSeconds = (int)Math.Ceiling(remaining.TotalSeconds),
        });
}
