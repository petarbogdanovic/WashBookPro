using System.Net.Http.Headers;

namespace WashBookPro.Api.Tests.Infrastructure;

// The first bytes of each accepted format; the API looks no further.
public static class TestImages
{
    public static byte[] Png(int size = 64, byte fill = 1) =>
        Padded([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], size, fill);

    public static byte[] Jpeg() => Padded([0xFF, 0xD8, 0xFF, 0xE0], 64, 2);

    public static byte[] WebP() => Padded("RIFF\0\0\0\0WEBPVP8 "u8.ToArray(), 64, 3);

    public static ByteArrayContent Content(byte[] bytes, string? type)
    {
        var content = new ByteArrayContent(bytes);
        if (type is not null) content.Headers.ContentType = MediaTypeHeaderValue.Parse(type);
        return content;
    }

    private static byte[] Padded(byte[] start, int size, byte fill)
    {
        var bytes = new byte[size];
        bytes.AsSpan().Fill(fill);
        start.CopyTo(bytes, 0);
        return bytes;
    }
}
