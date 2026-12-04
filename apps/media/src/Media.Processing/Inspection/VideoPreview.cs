using System.Globalization;
using System.Text.Json;

namespace Media.Processing.Inspection;

internal static class VideoPreview
{
    public const long MaxPreviewBytes = 8 * 1024 * 1024;
    private const int MaxInputSeconds = 120;

    internal static string Demuxer(string inputType) => inputType == "video/mp4" ? "mov" : "matroska";

    public static async Task<bool> CreateAsync(
        string directory, string inputType, CancellationToken cancellationToken)
    {
        var demuxer = Demuxer(inputType);
        var metadata = await MediaTool.RunAsync("ffprobe", directory,
            ["-v", "error", "-max_alloc", "67108864", "-protocol_whitelist", "file",
                "-f", demuxer, "-select_streams", "V:0", "-show_entries",
                "stream=width,height:format=duration", "-of", "json", "source"], cancellationToken);
        if (!WithinLimits(metadata)) return false;

        var result = await MediaTool.RunAsync("ffmpeg", directory,
            ["-nostdin", "-v", "error", "-max_alloc", "67108864", "-protocol_whitelist", "file",
                "-threads", "1", "-max_pixels", "2073600", "-xerror", "-f", demuxer, "-i", "source",
                "-map", "0:V:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
                "-t", "30", "-filter_threads", "1",
                "-vf", "fps=24,scale=w='min(iw,640)':h='min(ih,640)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
                "-c:v", "libx264", "-threads", "1", "-preset", "veryfast", "-pix_fmt", "yuv420p",
                "-crf", "24", "-maxrate", "1200k", "-bufsize", "2400k",
                "-c:a", "aac", "-ac", "2", "-ar", "44100", "-b:a", "96k",
                "-movflags", "+faststart", "-fs", MaxPreviewBytes.ToString(CultureInfo.InvariantCulture),
                "preview.mp4"], cancellationToken);
        return result is not null;
    }

    private static bool WithinLimits(string? metadata)
    {
        if (metadata is null) return false;
        using var document = JsonDocument.Parse(metadata);
        var root = document.RootElement;
        if (!root.TryGetProperty("streams", out var streams) || streams.GetArrayLength() != 1
            || !streams[0].TryGetProperty("width", out var width)
            || !streams[0].TryGetProperty("height", out var height)
            || !root.TryGetProperty("format", out var format)
            || !format.TryGetProperty("duration", out var duration)
            || !double.TryParse(duration.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var seconds))
            return false;
        return seconds is > 0 and <= MaxInputSeconds
            && width.GetInt32() is >= 2 and <= 1920
            && height.GetInt32() is >= 2 and <= 1920
            && (long)width.GetInt32() * height.GetInt32() <= 1920 * 1080;
    }
}
