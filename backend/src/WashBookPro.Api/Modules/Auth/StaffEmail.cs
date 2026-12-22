namespace WashBookPro.Api.Modules.Auth;

// Staff (User) emails are globally unique and stored trimmed + lowercase (ADR-031).
// Null/whitespace normalizes to an empty string so callers never deal with null.
public static class StaffEmail
{
    public static string Normalize(string? email)
        => string.IsNullOrWhiteSpace(email) ? string.Empty : email.Trim().ToLowerInvariant();
}
