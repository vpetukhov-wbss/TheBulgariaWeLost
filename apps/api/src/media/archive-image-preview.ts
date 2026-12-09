import {
  type MediaUpload,
  UploadPurpose,
} from './persistence/media-upload.schema';

const imageTypes = new Set(['image/jpeg', 'image/png']);

export function isArchivePreview(asset: MediaUpload): boolean {
  return (
    (asset.purpose === UploadPurpose.MaterialOriginal ||
      asset.purpose === UploadPurpose.SourceDocument) &&
    imageTypes.has(asset.contentType ?? '') &&
    imageTypes.has(asset.previewContentType ?? '') &&
    Boolean(
      asset.previewStorageLocationId &&
      asset.previewFileKey &&
      asset.previewLength,
    )
  );
}
