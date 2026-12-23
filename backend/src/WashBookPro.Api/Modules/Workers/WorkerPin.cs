namespace WashBookPro.Api.Modules.Workers;

public static class WorkerPin
{
    public const int Length = 4;
    public const int MaxFailedAttempts = 5;

    // Wrong PINs that lock even with correct ones in between, or a colleague would have
    // a few guesses after every sign-in of the worker.
    public const int MaxTotalFailedAttempts = 15;

    // How long after the last wrong PIN a correct one forgets the total.
    public static readonly TimeSpan FailedAttemptMemory = TimeSpan.FromHours(24);

    // How long after the end of a lockout a correct PIN forgets the lockouts before it.
    // Not sooner, or every sign-in of the worker would give a guesser a fresh start.
    public static readonly TimeSpan LockoutMemory = TimeSpan.FromHours(24);

    // Each lockout in a row lasts longer; from the third on it stays at an hour.
    public static TimeSpan LockDuration(int lockoutCount) => lockoutCount switch
    {
        <= 1 => TimeSpan.FromMinutes(5),
        2 => TimeSpan.FromMinutes(15),
        _ => TimeSpan.FromHours(1),
    };

    public const string FormatError = "PIN mora imati tačno 4 cifre.";

    // IsAsciiDigit, not IsDigit: the latter also accepts e.g. Arabic-Indic digits.
    public static bool IsValid(string? pin) => pin is { Length: Length } && pin.All(char.IsAsciiDigit);

    public static string Hash(string pin) => BCrypt.Net.BCrypt.HashPassword(pin);

    public static bool Verify(string pin, string hash) => BCrypt.Net.BCrypt.Verify(pin, hash);
}
