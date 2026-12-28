import type { FileUploadPayload } from './types';

export function draftQuery(input: string, draftAttachments: readonly FileUploadPayload[]): string {
  const hasImages = draftAttachments.some((f) => f.isImage);
  const hasTextFiles = draftAttachments.some((f) => !f.isImage && f.kind !== 'video');

  let queryText = input.trim();

  // If no text but has attachments, use default prompts
  if (!queryText) {
    const hasVideos = draftAttachments.some((f) => f.kind === 'video');
    if (hasImages && hasTextFiles && hasVideos) {
      queryText = 'Analyze these videos, files, and images.';
    } else if (hasVideos && hasImages) {
      queryText = 'Analyze this video and related images.';
    } else if (hasVideos && hasTextFiles) {
      queryText = 'Analyze this video with the attached text files.';
    } else if (hasVideos) {
      queryText = draftAttachments.length === 1 ? 'Analyze this video.' : 'Analyze these videos.';
    } else if (hasImages && hasTextFiles) {
      queryText = 'Analyze these files and images.';
    } else if (hasImages) {
      queryText = draftAttachments.length === 1 ? 'Analyze this image.' : 'Analyze these images.';
    } else if (hasTextFiles) {
      queryText = 'Process these files.';
    }
  }
  return queryText;
}

// One representation for the projected prompt and the serialized router request.
export function withTextAttachments(query: string, files: readonly FileUploadPayload[]): string {
  return query + files.filter(file => file.kind !== 'video' && !file.isImage && file.content)
    .map(file => `\n\n--- File: ${file.name} ---\n${file.content}`).join('');
}
