namespace WashBookPro.Api.Modules.Workers;

public static class WorkerPin
{
    public const int Length = 4;
    public const int MaxFailedAttempts = 5;
    public static readonly TimeSpan LockDuration = TimeSpan.FromMinutes(5);

    public const string FormatError = "PIN mora imati tačno 4 cifre.";

    // IsAsciiDigit, not IsDigit: the latter also accepts e.g. Arabic-Indic digits.
    public static bool IsValid(string? pin) => pin is { Length: Length } && pin.All(char.IsAsciiDigit);

    public static string Hash(string pin) => BCrypt.Net.BCrypt.HashPassword(pin);

    public static bool Verify(string pin, string hash) => BCrypt.Net.BCrypt.Verify(pin, hash);
}
