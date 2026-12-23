using System.Threading.RateLimiting;

namespace WashBookPro.Api.Common.Extensions;

// Several fixed windows over one partition key: a request passes only if every window
// has room, and only then is it counted, in all of them. A window starts with its first
// counted request.
//
// Not RateLimiter.CreateChained: a chain reports itself idle while one of its limiters
// still holds used permits, so a partitioned limiter drops it and the daily count with
// it. Its Retry-After is also the whole window, not what is left of it.
public sealed class MultiWindowRateLimiter : RateLimiter
{
    // RefusalReason is the text for the client; without it the general one is used.
    public sealed record Window(int PermitLimit, TimeSpan Length, string? RefusalReason = null);

    private sealed class Counter(Window window)
    {
        public Window Window { get; } = window;
        public int Used { get; set; }
        public long StartedAt { get; set; }
    }

    private readonly Lock _lock = new();
    private readonly TimeProvider _time;
    private readonly Counter[] _counters;
    private long _lastPermitAt;
    private long _successful;
    private long _failed;

    public MultiWindowRateLimiter(TimeProvider time, params Window[] windows)
    {
        foreach (var window in windows)
        {
            ArgumentOutOfRangeException.ThrowIfNegativeOrZero(window.PermitLimit);
            ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(window.Length, TimeSpan.Zero);
        }

        _time = time;
        _counters = [.. windows.Select(w => new Counter(w))];
        _lastPermitAt = time.GetTimestamp();
    }

    // Null (not idle) while any window still counts something: the owner of an idle
    // limiter throws it away.
    public override TimeSpan? IdleDuration
    {
        get
        {
            lock (_lock)
            {
                return _counters.Any(c => Remaining(c) is not null) ? null : _time.GetElapsedTime(_lastPermitAt);
            }
        }
    }

    public override RateLimiterStatistics GetStatistics()
    {
        lock (_lock)
        {
            foreach (var counter in _counters)
                Remaining(counter);

            return new RateLimiterStatistics
            {
                CurrentAvailablePermits = _counters.Min(c => c.Window.PermitLimit - c.Used),
                TotalSuccessfulLeases = _successful,
                TotalFailedLeases = _failed,
            };
        }
    }

    protected override RateLimitLease AttemptAcquireCore(int permitCount)
    {
        lock (_lock)
        {
            // Of the full windows, the one that stays full the longest answers.
            Window? full = null;
            var wait = TimeSpan.Zero;
            foreach (var counter in _counters)
            {
                var remaining = Remaining(counter);
                // A request for 0 permits asks whether there is room for one.
                if (counter.Used + Math.Max(permitCount, 1) <= counter.Window.PermitLimit)
                    continue;

                var left = remaining ?? counter.Window.Length;
                if (left > wait)
                    (full, wait) = (counter.Window, left);
            }

            if (full is not null)
            {
                _failed++;
                return new Lease(false, wait, full.RefusalReason);
            }

            if (permitCount > 0)
            {
                _lastPermitAt = _time.GetTimestamp();
                foreach (var counter in _counters)
                {
                    if (counter.Used == 0)
                        counter.StartedAt = _lastPermitAt;
                    counter.Used += permitCount;
                }
            }

            _successful++;
            return new Lease(true);
        }
    }

    // There is no queue: the answer is immediate.
    protected override ValueTask<RateLimitLease> AcquireAsyncCore(int permitCount, CancellationToken cancellationToken) =>
        new(AttemptAcquireCore(permitCount));

    // What is left of a window that counts something, null for an empty one. Empties a
    // window whose time has passed.
    private TimeSpan? Remaining(Counter counter)
    {
        if (counter.Used == 0)
            return null;

        var left = counter.Window.Length - _time.GetElapsedTime(counter.StartedAt);
        if (left > TimeSpan.Zero)
            return left;

        counter.Used = 0;
        return null;
    }

    private sealed class Lease(bool isAcquired, TimeSpan? retryAfter = null, string? reason = null) : RateLimitLease
    {
        public override bool IsAcquired => isAcquired;

        public override IEnumerable<string> MetadataNames
        {
            get
            {
                if (retryAfter is not null) yield return MetadataName.RetryAfter.Name;
                if (reason is not null) yield return MetadataName.ReasonPhrase.Name;
            }
        }

        public override bool TryGetMetadata(string metadataName, out object? metadata)
        {
            metadata = metadataName == MetadataName.RetryAfter.Name ? retryAfter
                : metadataName == MetadataName.ReasonPhrase.Name ? reason
                : null;
            return metadata is not null;
        }
    }
}
