using Media.ControlPlane;
using Media.Processing.Inspection;
using Xunit;

namespace Media.IntegrationTests;

public sealed class ExtendedMediaTests
{
    [Theory]
    [InlineData("mp4", "libx264")]
    [InlineData("webm", "libvpx-vp9")]
    public async Task Inspection_generates_a_separate_bounded_mp4_preview(string extension, string codec)
    {
        var fixture = Directory.CreateTempSubdirectory("archive-video-test-");
        try
        {
            var name = $"sample.{extension}";
            Assert.NotNull(await MediaTool.RunAsync("ffmpeg", fixture.FullName,
                ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=320x240:r=25",
                    "-t", "1", "-threads", "1", "-c:v", codec, name], CancellationToken.None));
            var original = await File.ReadAllBytesAsync(Path.Combine(fixture.FullName, name));
            var (result, preview) = await InspectAsync(original);
            Assert.Equal("inspected", result.Outcome);
            Assert.Equal("video/" + extension, result.ContentType);
            Assert.Equal("video/mp4", result.PreviewContentType);
            Assert.NotNull(preview);
            Assert.NotEqual(MediaApp.Sha256(original), MediaApp.Sha256(preview));
            Assert.InRange(preview.Length, 1, (int)VideoPreview.MaxPreviewBytes);
            Assert.Equal(MediaApp.Sha256(preview), result.PreviewSha256);
        }
        finally
        {
            fixture.Delete(recursive: true);
        }
    }

    [Fact]
    public async Task Video_brand_without_a_valid_movie_never_publishes_a_preview()
    {
        byte[] header = [0, 0, 0, 20, .. "ftypisom"u8, 0, 0, 0, 0, .. "isom"u8];
        var (result, preview) = await InspectAsync(header);
        Assert.Equal("unsupported_format", result.Outcome);
        Assert.Null(preview);
    }

    [Fact]
    public async Task A_WAV_audio_original_remains_playable_without_a_transcription_model()
    {
        var fixture = Directory.CreateTempSubdirectory("archive-wav-test-");
        try
        {
            Assert.NotNull(await MediaTool.RunAsync("ffmpeg", fixture.FullName,
                ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                    "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "episode.wav"],
                CancellationToken.None));
            var original = await File.ReadAllBytesAsync(Path.Combine(fixture.FullName, "episode.wav"));
            var (result, preview) = await InspectAsync(original);
            Assert.Equal("inspected", result.Outcome);
            Assert.Equal("audio/wav", result.PreviewContentType);
            Assert.Equal(original, preview);
            Assert.Null(result.ExtractedText);
        }
        finally
        {
            fixture.Delete(recursive: true);
        }
    }

    [Fact]
    public async Task Scanned_Bulgarian_PDF_produces_a_private_text_suggestion()
    {
        var scan = await File.ReadAllBytesAsync(Path.Combine(AppContext.BaseDirectory, "Fixtures", "bulgarian-scan.pdf"));
        var (result, preview) = await InspectAsync(scan);
        Assert.Equal("inspected", result.Outcome);
        Assert.Equal("application/pdf", result.PreviewContentType);
        Assert.Equal(scan, preview);
        Assert.NotNull(result.ExtractedText);
        Assert.Contains("Стара Загора", result.ExtractedText);
        Assert.Contains("1958", result.ExtractedText);
    }

    private static async Task<(InspectionResult Result, byte[]? Preview)> InspectAsync(byte[] original)
    {
        var storage = new MediaApp.FakeStorage { Bytes = original };
        var previewKey = new string('b', 64);
        var lease = new InspectionLease(
            Guid.NewGuid(), Guid.NewGuid(), new ObjectReference("archive", MediaApp.FileKey),
            new ObjectReference("archive", previewKey), original.Length, MediaApp.Sha256(original));
        using var budget = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var result = await InspectionProcessor.ProcessAsync(lease, storage, budget.Token);
        return (result, storage.BytesFor(previewKey));
    }
}
