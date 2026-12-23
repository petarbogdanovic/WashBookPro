using WashBookPro.Api.Common.Email;

namespace WashBookPro.Api.Tests.Infrastructure;

// A singleton that concurrent requests call in parallel, so all state is guarded
// by one lock.
public sealed class FakeEmailService : IEmailService
{
    private readonly Lock _gate = new();
    private readonly List<BookingConfirmationEmail> _sent = [];
    private bool _nextResult = true;
    private bool _throwNext;

    public bool NextResult
    {
        get { lock (_gate) return _nextResult; }
        set { lock (_gate) _nextResult = value; }
    }

    public bool ThrowNext
    {
        get { lock (_gate) return _throwNext; }
        set { lock (_gate) _throwNext = value; }
    }

    // A snapshot: safe to enumerate while requests are still sending.
    public IReadOnlyList<BookingConfirmationEmail> Sent
    {
        get { lock (_gate) return _sent.ToArray(); }
    }

    public Task<bool> SendBookingConfirmationAsync(
        BookingConfirmationEmail email,
        CancellationToken cancellationToken = default)
    {
        lock (_gate)
        {
            if (_throwNext)
            {
                _throwNext = false;
                throw new InvalidOperationException("fake email failure");
            }

            _sent.Add(email);
            var result = _nextResult;
            _nextResult = true;
            return Task.FromResult(result);
        }
    }
}
