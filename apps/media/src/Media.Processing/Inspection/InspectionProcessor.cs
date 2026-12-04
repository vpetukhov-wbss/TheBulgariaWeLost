using Media.ControlPlane;
using Media.Storage;
using Media.Storage.Content;

namespace Media.Processing.Inspection;

internal static class InspectionProcessor
{
    public static async Task<InspectionResult> ProcessAsync(
        InspectionLease lease, IObjectStorage storage, CancellationToken cancellationToken, string? modelPath = null)
    {
        await using var item = await storage.OpenReadAsync(
            lease.Object.StorageLocationId, lease.Object.FileKey, cancellationToken);
        if (item is null) return Failed(lease, "missing");
        if (item.Length != lease.Length) return Failed(lease, "integrity_mismatch");

        var content = await MediaContent.InspectAsync(item.Content, lease.Length, null, cancellationToken);
        if (content is null || !content.Matches(lease.Length, lease.Sha256))
            return Failed(lease, "integrity_mismatch");
        if (content.ContentType is null)
            return Failed(lease, "unsupported_format");

        if (MediaContent.IsEpisodeMedia(content.ContentType) || content.ContentType == "application/pdf" && lease.Length <= 32L * 1024 * 1024)
            return await ProcessArchiveFileAsync(lease, storage, content, modelPath, cancellationToken);

        await using (var original = await storage.OpenReadAsync(
                         lease.Object.StorageLocationId, lease.Object.FileKey, cancellationToken))
        {
            if (original is null || original.Length != content.Length)
                return Failed(lease, "integrity_mismatch");
            await storage.PublishAsync(
                lease.PreviewObject.StorageLocationId,
                lease.PreviewObject.FileKey,
                original.Content,
                cancellationToken);
        }

        await using var preview = await storage.OpenReadAsync(
            lease.PreviewObject.StorageLocationId, lease.PreviewObject.FileKey, cancellationToken);
        if (preview is null || preview.Length != content.Length)
            return Failed(lease, "integrity_mismatch");
        var previewContent = await MediaContent.InspectAsync(
            preview.Content, content.Length, null, cancellationToken);
        if (previewContent?.ContentType is null ||
            !previewContent.Matches(content.Length, content.Sha256))
            return Failed(lease, "integrity_mismatch");

        return new InspectionResult(
            lease.AttemptId,
            "inspected",
            content.Length,
            content.Sha256,
            content.ContentType,
            lease.PreviewObject,
            previewContent.Length,
            previewContent.Sha256,
            previewContent.ContentType);
    }

    private static async Task<InspectionResult> ProcessArchiveFileAsync(
        InspectionLease lease, IObjectStorage storage, MediaContent originalContent, string? modelPath,
        CancellationToken cancellationToken)
    {
        if (lease.Length > 32L * 1024 * 1024) return Failed(lease, "unsupported_format");
        var directory = Directory.CreateTempSubdirectory("archive-inspection-");
        try
        {
            var originalPath = Path.Combine(directory.FullName, "source");
            await using (var original = await storage.OpenReadAsync(
                             lease.Object.StorageLocationId, lease.Object.FileKey, cancellationToken))
            {
                if (original is null || original.Length != lease.Length)
                    return Failed(lease, "integrity_mismatch");
                await using var destination = File.Create(originalPath);
                var copied = await MediaContent.InspectAsync(original.Content, lease.Length, destination, cancellationToken);
                if (copied is null || !copied.Matches(lease.Length, lease.Sha256))
                    return Failed(lease, "integrity_mismatch");
            }

            var isVideo = MediaContent.IsVideo(originalContent.ContentType);
            var previewPath = originalPath;
            var expected = originalContent;
            if (isVideo)
            {
                if (!await VideoPreview.CreateAsync(directory.FullName, originalContent.ContentType!, cancellationToken))
                    return Failed(lease, "unsupported_format");
                previewPath = Path.Combine(directory.FullName, "preview.mp4");
                await using var preview = File.OpenRead(previewPath);
                var rendered = await MediaContent.InspectAsync(preview, VideoPreview.MaxPreviewBytes, null, cancellationToken);
                if (rendered?.ContentType != "video/mp4")
                    return Failed(lease, "unsupported_format");
                expected = rendered;
            }

            if (originalContent.ContentType == "audio/wav" &&
                !await ArchiveText.IsSupportedWavAsync(directory.FullName, cancellationToken))
                return Failed(lease, "unsupported_format");

            var extractedText = MediaContent.IsEpisodeMedia(originalContent.ContentType)
                ? await ArchiveText.TranscribeAsync(directory.FullName, originalContent.ContentType!, modelPath, cancellationToken)
                : await ArchiveText.ReadPdfAsync(directory.FullName, cancellationToken);

            await using var output = File.OpenRead(previewPath);
            await storage.PublishAsync(
                lease.PreviewObject.StorageLocationId, lease.PreviewObject.FileKey, output, cancellationToken);
            await using var stored = await storage.OpenReadAsync(
                lease.PreviewObject.StorageLocationId, lease.PreviewObject.FileKey, cancellationToken);
            if (stored is null || stored.Length != expected.Length)
                return Failed(lease, "integrity_mismatch");
            var verified = await MediaContent.InspectAsync(stored.Content, expected.Length, null, cancellationToken);
            if (verified is null || verified.ContentType != expected.ContentType || !verified.Matches(expected.Length, expected.Sha256))
                return Failed(lease, "integrity_mismatch");

            return new InspectionResult(
                lease.AttemptId, "inspected", lease.Length, lease.Sha256, originalContent.ContentType,
                lease.PreviewObject, verified.Length, verified.Sha256, verified.ContentType, extractedText);
        }
        finally
        {
            directory.Delete(recursive: true);
        }
    }

    private static InspectionResult Failed(InspectionLease lease, string outcome) =>
        new(lease.AttemptId, outcome);
}
