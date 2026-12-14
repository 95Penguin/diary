import type { Draft, DraftImage, JournalBackup } from '@/domain/journal';

type Media = JournalBackup['images'][number];

export function draftMediaCount(backup: JournalBackup) {
  return backup.drafts?.reduce((sum, draft) => sum + draft.images.length, 0) ?? 0;
}

export function draftMediaPaths(backup: JournalBackup) {
  return (backup.drafts ?? []).flatMap((draft) => draft.images.flatMap((image) =>
    [image.uri, image.pairedVideoUri, image.thumbnailUri].filter((path): path is string => Boolean(path))));
}

// Use the same file transfer as saved entries, with synthetic names that do not
// depend on user input. Thumbnails are disposable caches on the source device.
export async function mapDraftMedia(
  drafts: Draft[] | undefined, direction: 'pack' | 'restore', transfer: (media: Media) => Promise<Media>,
) {
  if (!drafts) return undefined;
  const mapped: Draft[] = [];
  for (const [index, draft] of drafts.entries()) {
    const images: DraftImage[] = [];
    for (const [position, image] of draft.images.entries()) {
      const item = await transfer({
        id: index + '-' + position, entryId: draft.id, sortOrder: position, createdAt: draft.createdAt,
        width: image.width, height: image.height, mediaType: image.mediaType, duration: image.duration,
        localUri: image.uri, pairedVideoLocalUri: image.pairedVideoUri,
        thumbnailLocalUri: direction === 'pack' ? null : image.thumbnailUri,
      });
      if (!item.localUri || (image.pairedVideoUri && !item.pairedVideoLocalUri)) throw new Error('missing-draft-media');
      images.push({
        uri: item.localUri, width: item.width, height: item.height, mediaType: item.mediaType,
        duration: item.duration, pairedVideoUri: item.pairedVideoLocalUri, thumbnailUri: item.thumbnailLocalUri,
      });
    }
    mapped.push({ ...draft, images });
  }
  return mapped;
}
