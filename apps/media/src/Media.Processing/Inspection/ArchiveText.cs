using System.ComponentModel;

namespace Media.Processing.Inspection;

internal static class ArchiveText
{
    private const int MaxCharacters = 20_000;

    public static async Task<string?> ReadPdfAsync(string directory, CancellationToken cancellationToken)
    {
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        budget.CancelAfter(TimeSpan.FromSeconds(25));
        try
        {
            // Fixed page and raster limits also cover scans without an embedded text layer.
            var result = await MediaTool.RunAsync("pdftoppm", directory,
                ["-f", "1", "-l", "5", "-r", "160", "-scale-to", "1800", "-gray", "source", "page"],
                budget.Token);
            if (result is null) return null;

            var pages = new List<string>();
            foreach (var page in Directory.EnumerateFiles(directory, "page-*.pgm").Order())
            {
                var text = await MediaTool.RunAsync("tesseract", directory,
                    [Path.GetFileName(page), "stdout", "-l", "bul+eng", "--psm", "3"], budget.Token);
                if (!string.IsNullOrWhiteSpace(text)) pages.Add(text.Trim());
            }
            return Limit(string.Join("\n\n", pages));
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return null;
        }
        catch (Win32Exception)
        {
            // Existing PDF previews remain available when the optional text tools are absent.
            return null;
        }
    }

    public static async Task<bool> IsSupportedWavAsync(string directory, CancellationToken cancellationToken)
    {
        var duration = await MediaTool.RunAsync("ffprobe", directory,
            ["-v", "error", "-max_alloc", "67108864", "-protocol_whitelist", "file",
                "-f", "wav", "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1", "source"], cancellationToken);
        if (!double.TryParse(duration, System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var seconds) || seconds is not (> 0 and <= 120))
            return false;
        return await MediaTool.RunAsync("ffmpeg", directory,
            ["-nostdin", "-v", "error", "-xerror", "-max_alloc", "67108864", "-protocol_whitelist", "file",
                "-threads", "1", "-f", "wav", "-i", "source", "-map", "0:a:0", "-f", "null", "-"],
            cancellationToken) is not null;
    }

    public static async Task<string?> TranscribeAsync(
        string directory, string inputType, string? modelPath, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(modelPath) || !File.Exists(modelPath)) return null;
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        budget.CancelAfter(TimeSpan.FromSeconds(25));
        try
        {
            var demuxer = inputType == "audio/wav" ? "wav" : VideoPreview.Demuxer(inputType);
            var extracted = await MediaTool.RunAsync("ffmpeg", directory,
                ["-nostdin", "-v", "error", "-max_alloc", "67108864", "-protocol_whitelist", "file",
                    "-threads", "1", "-f", demuxer, "-i", "source", "-map", "0:a:0",
                    "-t", "60", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "speech.wav"],
                budget.Token);
            if (extracted is null) return null;
            var text = await MediaTool.RunAsync("whisper-cli", directory,
                ["-m", modelPath, "-f", "speech.wav", "-l", "bg", "-t", "2",
                    "-nt", "-otxt", "-of", "speech"], budget.Token);
            var output = new FileInfo(Path.Combine(directory, "speech.txt"));
            if (text is null || !output.Exists || output.Length > 64 * 1024) return null;
            return Limit(await File.ReadAllTextAsync(output.FullName, budget.Token));
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return null;
        }
        catch (Win32Exception)
        {
            return null;
        }
    }

    private static string? Limit(string text)
    {
        text = text.Trim();
        if (text.Length == 0) return null;
        if (text.Length <= MaxCharacters) return text;
        var length = char.IsHighSurrogate(text[MaxCharacters - 1]) ? MaxCharacters - 1 : MaxCharacters;
        return text[..length];
    }
}
