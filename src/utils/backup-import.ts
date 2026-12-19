import type { JournalBackup } from '@/domain/journal';
import { validateEntryLinks } from './backup-entry-links.ts';
import { parseJournalTemplateSettings } from './journal-templates.ts';
import { EARLIEST_TIME_PIXEL_YEAR, isTimePixelDate } from './time-pixels.ts';

function isString(value: unknown): value is string { return typeof value === 'string'; }
function isNullableString(value: unknown): value is string | null { return value === null || isString(value); }
function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || isNullableString(value);
}
function isOptionalNullableNumber(value: unknown): value is number | null | undefined {
  return value === undefined || value === null || (typeof value === 'number' && Number.isFinite(value));
}
function isMediaType(value: unknown) {
  return value === undefined || value === 'image' || value === 'video' || value === 'livePhoto';
}
function isDateKey(value: unknown): value is string {
  if (!isString(value) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function isMetadataCatalog(value: unknown) {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object') return false;
  const catalog = value as NonNullable<JournalBackup['metadataCatalog']>;
  const categories = new Set(['家', '学校', '工作', '旅行', '常去', '想再去']);
  return Array.isArray(catalog.tags) && catalog.tags.every(isString)
    && Array.isArray(catalog.locations) && catalog.locations.every(isString)
    && Array.isArray(catalog.pinnedTags) && catalog.pinnedTags.every(isString)
    && Array.isArray(catalog.pinnedLocations) && catalog.pinnedLocations.every(isString)
    && Boolean(catalog.locationDetails) && typeof catalog.locationDetails === 'object'
    && Object.values(catalog.locationDetails).every((detail) =>
      Boolean(detail) && isString(detail.address)
      && (detail.latitude === null || (typeof detail.latitude === 'number' && Number.isFinite(detail.latitude)))
      && (detail.longitude === null || (typeof detail.longitude === 'number' && Number.isFinite(detail.longitude)))
      && (detail.category === undefined || detail.category === null || categories.has(detail.category))
      && (detail.favorite === undefined || typeof detail.favorite === 'boolean'));
}

function hasUniqueIds(items: { id: string }[]) {
  return new Set(items.map((item) => item.id)).size === items.length;
}

export function parseJournalBackup(contents: string): JournalBackup {
  let value: unknown;
  try { value = JSON.parse(contents); } catch { throw new Error('invalid-json'); }
  if (!value || typeof value !== 'object') throw new Error('invalid-backup');
  const backup = value as Partial<JournalBackup>;
  if (backup.format !== 'shishi-journal' || ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].some((version) => backup.version === version)) throw new Error('unsupported-backup');
  if (!Array.isArray(backup.entries) || !Array.isArray(backup.followUps) || !Array.isArray(backup.tags) || !Array.isArray(backup.images)) throw new Error('invalid-backup');
  if (backup.version === 17 || (backup.version === 18 && backup.drafts !== undefined)) {
    const drafts = backup.drafts;
    if (!Array.isArray(drafts) || !drafts.every((draft, index) =>
      draft && isString(draft.id) && Boolean(draft.id.trim()) && isString(draft.content)
      && [draft.occurredAt, draft.createdAt, draft.updatedAt].every((date) => isString(date) && Number.isFinite(Date.parse(date)))
      && isNullableString(draft.mood) && isNullableString(draft.weather) && isNullableString(draft.locationName)
      && (draft.latitude === null || Number.isFinite(draft.latitude)) && (draft.longitude === null || Number.isFinite(draft.longitude))
      && Array.isArray(draft.tags) && draft.tags.every(isString) && Array.isArray(draft.images)
      && draft.images.every((image, position) => {
        const base = 'media/drafts/' + index + '-' + position + '/';
        const matches = (path: unknown, name: string) => isString(path) && path.startsWith(base + name + '.')
          && /^[a-zA-Z0-9]+$/.test(path.slice((base + name + '.').length));
        return image && matches(image.uri, 'primary') && (image.pairedVideoUri == null || matches(image.pairedVideoUri, 'paired'))
          && (image.thumbnailUri == null || matches(image.thumbnailUri, 'thumbnail'))
          && Number.isFinite(image.width) && Number.isFinite(image.height)
          && isMediaType(image.mediaType) && isOptionalNullableNumber(image.duration);
      })
    ) || !hasUniqueIds(drafts)) throw new Error('invalid-backup');
  } else if (backup.drafts !== undefined) throw new Error('invalid-backup');
  const validEntries = backup.entries.every((item) => item && isString(item.id) && isString(item.content) && isString(item.occurredAt) && isString(item.createdAt) && isString(item.updatedAt) && isNullableString(item.deletedAt));
  const validSleepRecords = backup.sleepRecords === undefined || (Array.isArray(backup.sleepRecords) && backup.sleepRecords.every((item) => item && isString(item.id) && isDateKey(item.nightDate) && isString(item.occurredAt) && !Number.isNaN(Date.parse(item.occurredAt)) && isString(item.createdAt) && isString(item.updatedAt)));
  const validSleepRecordDeletions = backup.sleepRecordDeletions === undefined || (Array.isArray(backup.sleepRecordDeletions) && backup.sleepRecordDeletions.every((item) => item && isString(item.id) && isString(item.deletedAt) && !Number.isNaN(Date.parse(item.deletedAt))));
  const correction = backup.sleepHistoryCorrection;
  const validSleepHistoryCorrection = correction === undefined || (
    correction.source === 'sleep-docx-20261027'
    && Array.isArray(correction.replacements)
    && correction.replacements.length <= 5000
    && correction.replacements.every((item) => item && /^sleep-docx-\d{8}$/.test(item.legacyId) && /^sleep-docx-corrected-\d{8}$/.test(item.correctedId))
    && new Set(correction.replacements.map((item) => item.legacyId)).size === correction.replacements.length
    && backup.version === 16 && backup.timezone === 'Asia/Shanghai'
    && validSleepRecords && Array.isArray(backup.sleepRecords)
    && backup.sleepRecords.every((item) => /^sleep-docx-corrected-\d{8}$/.test(item.id))
    && correction.replacements.every((item) => backup.sleepRecords?.some((record) => record.id === item.correctedId))
    && validSleepRecordDeletions && !backup.sleepRecordDeletions?.length
    && !backup.entries.length && !backup.followUps.length && !backup.images.length && !backup.tags.length
  );
  const validFollowUps = backup.followUps.every((item) => item && isString(item.id) && isString(item.entryId) && isString(item.content) && isString(item.createdAt) && isString(item.updatedAt) && isNullableString(item.deletedAt));
  const validTags = backup.tags.every((item) => item && isString(item.entryId) && isString(item.label) && typeof item.sortOrder === 'number');
  const validImages = backup.images.every((item) => item && isString(item.id) && isString(item.entryId) && isString(item.localUri) && typeof item.width === 'number' && Number.isFinite(item.width) && typeof item.height === 'number' && Number.isFinite(item.height) && typeof item.sortOrder === 'number' && Number.isFinite(item.sortOrder) && isString(item.createdAt) && isMediaType(item.mediaType) && isOptionalNullableString(item.pairedVideoLocalUri) && isOptionalNullableNumber(item.duration) && isOptionalNullableString(item.thumbnailLocalUri) && isOptionalNullableString(item.dataBase64) && isOptionalNullableString(item.mimeType) && isOptionalNullableString(item.pairedVideoDataBase64) && isOptionalNullableString(item.pairedVideoMimeType) && isOptionalNullableString(item.thumbnailDataBase64) && isOptionalNullableString(item.thumbnailMimeType));
  const validFollowUpImages = backup.followUpImages === undefined || (Array.isArray(backup.followUpImages) && backup.followUpImages.every((item) => item && isString(item.id) && isString(item.followUpId) && isString(item.localUri) && typeof item.width === 'number' && Number.isFinite(item.width) && typeof item.height === 'number' && Number.isFinite(item.height) && typeof item.sortOrder === 'number' && Number.isFinite(item.sortOrder) && isString(item.createdAt) && isMediaType(item.mediaType) && isOptionalNullableString(item.pairedVideoLocalUri) && isOptionalNullableNumber(item.duration) && isOptionalNullableString(item.thumbnailLocalUri) && isOptionalNullableString(item.dataBase64) && isOptionalNullableString(item.mimeType) && isOptionalNullableString(item.pairedVideoDataBase64) && isOptionalNullableString(item.pairedVideoMimeType) && isOptionalNullableString(item.thumbnailDataBase64) && isOptionalNullableString(item.thumbnailMimeType)));
  const validVersions = backup.versions === undefined || (Array.isArray(backup.versions) && backup.versions.every((item) => item && isString(item.id) && isString(item.entryId) && isString(item.content) && isString(item.occurredAt) && isString(item.createdAt) && Array.isArray(item.tags)));
  const validSuppressed = backup.suppressedMemoryEntryIds === undefined || (Array.isArray(backup.suppressedMemoryEntryIds) && backup.suppressedMemoryEntryIds.every(isString));
  const validMediaMetadata = backup.mediaMetadata === undefined || (Array.isArray(backup.mediaMetadata) && backup.mediaMetadata.every((item) => item && isString(item.id) && (item.source === 'entry' || item.source === 'followUp' || item.source === 'timeCapsule') && isNullableString(item.capturedAt) && isNullableString(item.mimeType) && isNullableString(item.originalFilename)));
  const validCapsules = backup.timeCapsules === undefined || (Array.isArray(backup.timeCapsules) && backup.timeCapsules.every((item) => item && isString(item.id) && isString(item.title) && isString(item.content) && isString(item.openAt) && isNullableString(item.openedAt) && isString(item.createdAt) && isString(item.updatedAt) && isNullableString(item.deletedAt) && typeof item.notificationEnabled === 'boolean'));
  const validCapsuleReplies = backup.timeCapsuleReplies === undefined || (Array.isArray(backup.timeCapsuleReplies) && backup.timeCapsuleReplies.every((item) => item && isString(item.id) && isString(item.capsuleId) && isString(item.content) && isString(item.createdAt) && isString(item.updatedAt)));
  const validCapsuleImages = backup.timeCapsuleImages === undefined || (Array.isArray(backup.timeCapsuleImages) && backup.timeCapsuleImages.every((item) => item && isString(item.id) && isString(item.capsuleId) && isString(item.localUri) && typeof item.width === 'number' && Number.isFinite(item.width) && typeof item.height === 'number' && Number.isFinite(item.height) && typeof item.sortOrder === 'number' && Number.isFinite(item.sortOrder) && isString(item.createdAt) && isMediaType(item.mediaType) && isOptionalNullableString(item.pairedVideoLocalUri) && isOptionalNullableNumber(item.duration) && isOptionalNullableString(item.thumbnailLocalUri) && isOptionalNullableString(item.dataBase64) && isOptionalNullableString(item.mimeType) && isOptionalNullableString(item.pairedVideoDataBase64) && isOptionalNullableString(item.pairedVideoMimeType) && isOptionalNullableString(item.thumbnailDataBase64) && isOptionalNullableString(item.thumbnailMimeType)));
  const validTimePixelSettings = backup.timePixelSettings === undefined || (backup.timePixelSettings !== null && typeof backup.timePixelSettings === 'object'
    &&
    isTimePixelDate(backup.timePixelSettings.originDate)
    && (backup.timePixelSettings.endYear == null || (Number.isInteger(backup.timePixelSettings.endYear)
      && backup.timePixelSettings.endYear >= Number(backup.timePixelSettings.originDate.slice(0, 4))
      && backup.timePixelSettings.endYear <= 9999))
    && (backup.timePixelSettings.unitCustomized === undefined || typeof backup.timePixelSettings.unitCustomized === 'boolean')
    && (backup.timePixelSettings.rangeMode === 'all' || backup.timePixelSettings.rangeMode === 'year')
    && (backup.timePixelSettings.rangeMode === 'all' ? backup.timePixelSettings.selectedYear === null
      : Number.isInteger(backup.timePixelSettings.selectedYear) && backup.timePixelSettings.selectedYear !== null
        && backup.timePixelSettings.selectedYear >= EARLIEST_TIME_PIXEL_YEAR
        && backup.timePixelSettings.selectedYear <= 9999)
    && (backup.timePixelSettings.unit === 'year' || backup.timePixelSettings.unit === 'month' || backup.timePixelSettings.unit === 'day')
    && (backup.timePixelSettings.colorMode === 'location' || backup.timePixelSettings.colorMode === 'stage')
    && isString(backup.timePixelSettings.updatedAt)
  );
  const validTimePixelCategories = backup.timePixelCategories === undefined || (Array.isArray(backup.timePixelCategories) && backup.timePixelCategories.every((item) => item
    && isString(item.id)
    && (item.kind === 'location' || item.kind === 'stage')
    && isString(item.name) && item.name.trim().length > 0
    && isString(item.colorToken) && item.colorToken.length > 0
    && isString(item.createdAt)
    && isString(item.updatedAt)));
  const validTimePixelRanges = backup.timePixelRanges === undefined || (Array.isArray(backup.timePixelRanges) && backup.timePixelRanges.every((item) => item
    && isString(item.id)
    && (item.kind === 'location' || item.kind === 'stage')
    && isString(item.categoryId)
    && isDateKey(item.startDate)
    && isDateKey(item.endDate)
    && item.startDate <= item.endDate
    && isNullableString(item.note)
    && isString(item.createdAt)
    && isString(item.updatedAt)));
  const validMetadataCatalog = isMetadataCatalog(backup.metadataCatalog);
  const validJournalTemplates = backup.journalTemplates === undefined || (() => {
    const parsed = parseJournalTemplateSettings(backup.journalTemplates);
    const source = backup.journalTemplates;
    return Boolean(source) && typeof source === 'object'
      && Object.keys(parsed.systemOverrides).length === Object.keys(source.systemOverrides ?? {}).length
      && parsed.custom.length === (Array.isArray(source.custom) ? source.custom.length : -1);
  })();
  const preferences = backup.appPreferences;
  const validAppPreferences = preferences === undefined || (
    isString(preferences.nickname)
    && isString(preferences.signature)
    && isNullableString(preferences.avatarLocalUri)
    && isOptionalNullableString(preferences.avatarDataBase64)
    && isOptionalNullableString(preferences.avatarMimeType)
    && ['system', 'light', 'dark'].includes(preferences.themeMode)
    && ['verySmall', 'small', 'standard', 'large', 'veryLarge'].includes(preferences.fontSize)
    && ['cream', 'white', 'warm', 'green', 'cyan', 'blue', 'pink', 'red', 'lavender', 'gray', 'night'].includes(preferences.readingTheme)
    && ['serif', 'sans', 'light', 'mono', 'system'].includes(preferences.readingFont)
    && (preferences.readingComfort === undefined || ['compact', 'comfortable', 'spacious'].includes(preferences.readingComfort))
    && typeof preferences.appLockEnabled === 'boolean'
    && [0, 60, 300].includes(preferences.appLockDelaySeconds)
    && [0, 7, 14, 30].includes(preferences.backupReminderDays)
    && (preferences.locationPrivacyMode === undefined || ['precise', 'approximate', 'nameOnly', 'ask'].includes(preferences.locationPrivacyMode))
    && (preferences.exportLocationMode === undefined || ['include', 'hidden'].includes(preferences.exportLocationMode))
  );
  if (!validEntries || !validSleepRecords || !validSleepRecordDeletions || !validSleepHistoryCorrection || !validFollowUps || !validTags || !validImages || !validFollowUpImages || !validVersions || !validSuppressed || !validMediaMetadata || !validCapsules || !validCapsuleReplies || !validCapsuleImages || !validTimePixelSettings || !validTimePixelCategories || !validTimePixelRanges || !validMetadataCatalog || !validJournalTemplates || !validAppPreferences) throw new Error('invalid-backup');

  const entries = backup.entries as JournalBackup['entries'];
  const sleepRecords = backup.sleepRecords ?? [];
  const sleepRecordDeletions = backup.sleepRecordDeletions ?? [];
  const followUps = backup.followUps as JournalBackup['followUps'];
  const images = backup.images as JournalBackup['images'];
  const followUpImages = (backup.followUpImages ?? []) as NonNullable<JournalBackup['followUpImages']>;
  const versions = (backup.versions ?? []) as NonNullable<JournalBackup['versions']>;
  const capsules = backup.timeCapsules ?? [];
  const capsuleReplies = backup.timeCapsuleReplies ?? [];
  const capsuleImages = backup.timeCapsuleImages ?? [];
  const timePixelCategories = backup.timePixelCategories ?? [];
  const timePixelRanges = backup.timePixelRanges ?? [];
  const timePixelCategoryNames = timePixelCategories.map((item) => `${item.kind}\0${item.name.trim().toLocaleLowerCase()}`);
  if (!hasUniqueIds(entries) || !hasUniqueIds(sleepRecords) || !hasUniqueIds(sleepRecordDeletions) || sleepRecordDeletions.some((item) => sleepRecords.some((record) => record.id === item.id)) || new Set(sleepRecords.map((item) => item.nightDate)).size !== sleepRecords.length || !hasUniqueIds(followUps) || !hasUniqueIds(images) || !hasUniqueIds(followUpImages) || !hasUniqueIds(versions) || !hasUniqueIds(capsules) || !hasUniqueIds(capsuleReplies) || !hasUniqueIds(capsuleImages) || !hasUniqueIds(timePixelCategories) || !hasUniqueIds(timePixelRanges)) {
    throw new Error('invalid-backup');
  }
  if (new Set(timePixelCategoryNames).size !== timePixelCategoryNames.length) throw new Error('invalid-backup');
  const entryIds = new Set(entries.map((item) => item.id));
  validateEntryLinks(backup, entryIds);
  const followUpIds = new Set(followUps.map((item) => item.id));
  const capsuleIds = new Set(capsules.map((item) => item.id));
  const imageIds = new Set(images.map((item) => item.id));
  const followUpImageIds = new Set(followUpImages.map((item) => item.id));
  const capsuleImageIds = new Set(capsuleImages.map((item) => item.id));
  const timePixelCategoryById = new Map(timePixelCategories.map((item) => [item.id, item]));
  if (
    followUps.some((item) => !entryIds.has(item.entryId))
    || images.some((item) => !entryIds.has(item.entryId))
    || followUpImages.some((item) => !followUpIds.has(item.followUpId))
    || (backup.tags as JournalBackup['tags']).some((item) => !entryIds.has(item.entryId))
    || versions.some((item) => !entryIds.has(item.entryId))
    || (backup.suppressedMemoryEntryIds ?? []).some((id) => !entryIds.has(id))
    || capsuleReplies.some((item) => !capsuleIds.has(item.capsuleId))
    || capsuleImages.some((item) => !capsuleIds.has(item.capsuleId))
    || timePixelRanges.some((item) => timePixelCategoryById.get(item.categoryId)?.kind !== item.kind)
    || (backup.mediaMetadata ?? []).some((item) => item.source === 'entry' ? !imageIds.has(item.id) : item.source === 'followUp' ? !followUpImageIds.has(item.id) : !capsuleImageIds.has(item.id))
  ) {
    throw new Error('invalid-backup');
  }
  return backup as JournalBackup;
}
