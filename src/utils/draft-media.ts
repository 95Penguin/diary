import * as ImagePicker from 'expo-image-picker';

import type { PendingMedia } from '@/domain/journal';
import type { ImageSaveQuality } from '@/preferences/app-preferences';
import { prepareImagesForStorage } from '@/utils/image-processing';
import { journalPickerOptions, pickedMediaMetadata, pickedMediaSizeLabel } from '@/utils/image-quality';
import { deleteJournalImage, persistJournalImage } from '@/utils/image-storage';
import { createPersistentImageThumbnail } from '@/utils/image-thumbnail-cache';
import { getPickerMediaType, preparePickedMedia } from '@/utils/picker-media';
import { createPersistentVideoThumbnail } from '@/utils/video-thumbnail-cache';

export async function pickDraftMedia(limit: number, quality: ImageSaveQuality, camera = false,
  progress?: (message: string | null) => void) {
  if (limit <= 0) return null;
  if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) throw new Error('camera-denied');
  const result = camera ? await ImagePicker.launchCameraAsync({
    mediaTypes: ['images', 'videos'], videoMaxDuration: 60, ...journalPickerOptions(quality),
  }) : await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, selectionLimit: limit, ...journalPickerOptions(quality),
  });
  if (result.canceled) return null;
  const prepared = await preparePickedMedia(await prepareImagesForStorage(result.assets.slice(0, limit), quality, progress), progress);
  if (!prepared?.length) return null;
  const images: PendingMedia[] = [];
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
