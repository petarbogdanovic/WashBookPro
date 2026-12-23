using System.Globalization;
using System.Text;
using WashBookPro.Api.Modules.Washes.Entities;

namespace WashBookPro.Api.Modules.Washes;

public static class PlateNumber
{
    // Upper case without spaces and dashes; Latin letters keep their diacritics (Š, Đ,
    // Č, Ć, Ž, Ü). Null when the result is not a plate. Letters of other scripts are
    // refused, not transliterated: a Cyrillic "НС" would not match a camera's "NS".
    public static string? Normalize(string? input, out bool nonLatin)
    {
        nonLatin = false;
        if (input is null) return null;

        var plate = new StringBuilder(input.Length);
        // FormC: a letter typed as base + combining mark becomes one letter.
        foreach (var c in input.Normalize(NormalizationForm.FormC))
        {
            if (char.IsWhiteSpace(c) || char.GetUnicodeCategory(c) == UnicodeCategory.DashPunctuation)
                continue;
            if (char.IsLetter(c) && !IsLatinLetter(c))
            {
                nonLatin = true;
                return null;
            }
            if (!char.IsLetter(c) && !char.IsAsciiDigit(c))
                return null;
            plate.Append(char.ToUpperInvariant(c));
        }

        return plate.Length is >= Wash.PlateMinLength and <= Wash.PlateMaxLength ? plate.ToString() : null;
    }

    // A-Z and the accented Latin letters. Call only for letters: the range also holds
    // the multiplication and division signs.
    private static bool IsLatinLetter(char c) => char.IsAsciiLetter(c) || c is >= '\u00C0' and <= '\u024F';
}
