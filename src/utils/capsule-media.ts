import * as ImagePicker from 'expo-image-picker';

import type { CapsuleDraftMedia } from '@/database/time-capsule-draft';
import type { ImageSaveQuality } from '@/preferences/app-preferences';
import { prepareImagesForStorage } from '@/utils/image-processing';
import { journalPickerOptions, pickedMediaMetadata, pickedMediaSizeLabel } from '@/utils/image-quality';
import { deleteJournalImage, persistJournalImage } from '@/utils/image-storage';
import { createPersistentImageThumbnail } from '@/utils/image-thumbnail-cache';
import { getPickerMediaType, preparePickedMedia } from '@/utils/picker-media';
import { createPersistentVideoThumbnail } from '@/utils/video-thumbnail-cache';

export async function pickCapsuleMedia(limit: number, quality: ImageSaveQuality) {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, selectionLimit: limit, ...journalPickerOptions(quality),
  });
  if (result.canceled) return null;
  const prepared = await preparePickedMedia(await prepareImagesForStorage(result.assets.slice(0, limit), quality));
  if (!prepared?.length) return null;
  const images: CapsuleDraftMedia[] = [];
  const copied: string[] = [];
  try {
    for (const asset of prepared) {
      const uri = await persistJournalImage(asset.uri, asset.fileName);
      copied.push(uri);
      const mediaType = getPickerMediaType(asset);
      const thumbnailUri = mediaType === 'video'
        ? await createPersistentVideoThumbnail(uri) : await createPersistentImageThumbnail(uri);
      if (thumbnailUri) copied.push(thumbnailUri);
      images.push({
        uri, width: asset.width, height: asset.height, mediaType, thumbnailUri,
        pairedVideoUri: null, duration: asset.duration ?? null, metadata: pickedMediaMetadata(asset),
      });
    }
  } catch (error) {
    copied.forEach(deleteJournalImage);
    throw error;
  }
  return { images, message: pickedMediaSizeLabel(prepared, quality) };
}
