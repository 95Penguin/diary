import type { SQLiteDatabase } from 'expo-sqlite';
import type { ImportResult, JournalBackup, JournalMediaType } from '@/domain/journal';
import type { EntryVersionRow } from './entry-rows.ts';
import { getMetadataCatalog, saveMetadataCatalog, type MetadataCatalog } from './metadata-catalog.ts';
import { parseJsonArray } from './row-helpers.ts';
import { publishJournalDataChange } from '../utils/journal-data-events.ts';
import { listDrafts } from './draft-repository.ts';
import { localDateKey } from '../utils/entry-time-range.ts';
import { getJournalTemplateSettings, saveJournalTemplateSettings } from './template-repository.ts';
import { mergeJournalTemplateSettings } from '../utils/journal-templates.ts';
import { mergeRestoredTimePixelRanges, type TimePixelRange } from './time-pixel-repository.ts';
import { normalizeTimePixelSettings } from '../utils/time-pixels.ts';
import { readSleepBackup } from './sleep-repository.ts';
import { cleanupTimeCapsuleReplyDrafts } from './time-capsule-repository.ts';
import { validateEntryLinks } from '../utils/backup-entry-links.ts';

export async function createJournalExport(db: SQLiteDatabase, includeDrafts = false): Promise<JournalBackup> {
  const drafts = includeDrafts ? await listDrafts(db) : undefined;
  const sleepBackup = await readSleepBackup(db);
  const entries = await db.getAllAsync<{
    id: string; content: string; occurred_at: string; created_at: string; updated_at: string; mood: string | null; weather: string | null; favorited_at: string | null; location_name: string | null; latitude: number | null; longitude: number | null; deleted_at: string | null;
  }>('SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude, deleted_at FROM entries ORDER BY occurred_at ASC');
  const links = await db.getAllAsync<{ leftId: string; rightId: string; updatedAt: string; deleted: number }>(
    'SELECT left_id AS leftId, right_id AS rightId, updated_at AS updatedAt, deleted FROM entry_links ORDER BY left_id, right_id',
  );
  const followUps = await db.getAllAsync<{
    id: string; entry_id: string; content: string; created_at: string; updated_at: string; deleted_at: string | null;
  }>('SELECT id, entry_id, content, created_at, updated_at, deleted_at FROM follow_ups ORDER BY created_at ASC');
  const images = await db.getAllAsync<{
    id: string; entry_id: string; uri: string; width: number; height: number; sort_order: number; created_at: string; media_type: JournalMediaType; paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null;
  }>('SELECT id, entry_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri FROM entry_images ORDER BY entry_id, sort_order ASC');
  const followUpImages = await db.getAllAsync<{
    id: string; follow_up_id: string; uri: string; width: number; height: number; sort_order: number; created_at: string; media_type: JournalMediaType; paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null;
  }>('SELECT id, follow_up_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri FROM follow_up_images WHERE follow_up_id IN (SELECT f.id FROM follow_ups f JOIN entries e ON e.id = f.entry_id WHERE f.deleted_at IS NULL OR f.deleted_at = e.deleted_at) ORDER BY follow_up_id, sort_order ASC');
  const tags = await db.getAllAsync<{ entry_id: string; label: string; sort_order: number }>(
    'SELECT entry_id, label, sort_order FROM entry_tags ORDER BY entry_id, sort_order ASC',
  );
  const versions = await db.getAllAsync<EntryVersionRow>(
    `SELECT id, entry_id, content, occurred_at, mood, weather, location_name, latitude, longitude, tags_json, created_at
     FROM entry_versions ORDER BY entry_id, created_at ASC`,
  );
  const suppressed = await db.getAllAsync<{ entry_id: string }>('SELECT entry_id FROM memory_suppressed_entries');
  const capsules = await db.getAllAsync<{ id: string; title: string; content: string; open_at: string; opened_at: string | null; created_at: string; updated_at: string; deleted_at: string | null; notification_enabled: number }>('SELECT id, title, content, open_at, opened_at, created_at, updated_at, deleted_at, notification_enabled FROM time_capsules ORDER BY created_at ASC');
  const capsuleReplies = await db.getAllAsync<{ id: string; capsule_id: string; content: string; created_at: string; updated_at: string }>('SELECT id, capsule_id, content, created_at, updated_at FROM time_capsule_replies ORDER BY created_at ASC');
  const capsuleImages = await db.getAllAsync<{ id: string; capsule_id: string; uri: string; width: number; height: number; sort_order: number; created_at: string; media_type: JournalMediaType; paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null }>('SELECT id, capsule_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri FROM time_capsule_images ORDER BY capsule_id, sort_order ASC');
  const timePixelSettings = await db.getFirstAsync<{ origin_date: string; range_mode: 'all' | 'year'; selected_year: number | null; end_year: number | null; unit_customized: number; unit: 'year' | 'month' | 'day'; color_mode: 'location' | 'stage'; updated_at: string }>('SELECT origin_date, range_mode, selected_year, end_year, unit_customized, unit, color_mode, updated_at FROM time_pixel_settings WHERE id = 1');
  const timePixelCategories = await db.getAllAsync<{ id: string; kind: 'location' | 'stage'; name: string; color_token: string; created_at: string; updated_at: string }>('SELECT id, kind, name, color_token, created_at, updated_at FROM time_pixel_categories ORDER BY kind, created_at ASC');
  const timePixelRanges = await db.getAllAsync<{ id: string; kind: 'location' | 'stage'; category_id: string; start_date: string; end_date: string; note: string | null; created_at: string; updated_at: string }>('SELECT id, kind, category_id, start_date, end_date, note, created_at, updated_at FROM time_pixel_ranges ORDER BY start_date, created_at ASC');
  const mediaMetadata = await db.getAllAsync<{ id: string; source: 'entry' | 'followUp' | 'timeCapsule'; captured_at: string | null; mime_type: string | null; original_filename: string | null }>(`
    SELECT i.id, 'entry' AS source, m.captured_at, m.mime_type, m.original_filename FROM entry_images i INNER JOIN media_metadata m ON m.uri = i.uri
    UNION ALL SELECT i.id, 'followUp' AS source, m.captured_at, m.mime_type, m.original_filename FROM follow_up_images i INNER JOIN media_metadata m ON m.uri = i.uri
      JOIN follow_ups f ON f.id = i.follow_up_id JOIN entries e ON e.id = f.entry_id
      WHERE f.deleted_at IS NULL OR f.deleted_at = e.deleted_at
    UNION ALL SELECT i.id, 'timeCapsule' AS source, m.captured_at, m.mime_type, m.original_filename FROM time_capsule_images i INNER JOIN media_metadata m ON m.uri = i.uri
  `);
  const metadataCatalog = await getMetadataCatalog(db);
  const journalTemplates = await getJournalTemplateSettings(db);
  const preferencesRow = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'app-preferences'");
  let appPreferences: JournalBackup['appPreferences'];
  if (preferencesRow) {
    try {
      const stored = JSON.parse(preferencesRow.value) as Record<string, unknown>;
      appPreferences = {
        nickname: typeof stored.nickname === 'string' ? stored.nickname : '拾时',
        signature: typeof stored.signature === 'string' ? stored.signature : '把日子慢慢收好。',
        avatarLocalUri: typeof stored.avatarUri === 'string' ? stored.avatarUri : null,
        themeMode: stored.themeMode === 'light' || stored.themeMode === 'dark' ? stored.themeMode : 'system',
        fontSize: stored.fontSize === 'verySmall' || stored.fontSize === 'small' || stored.fontSize === 'large' || stored.fontSize === 'veryLarge' ? stored.fontSize : 'standard',
        readingTheme: stored.readingTheme === 'white' || stored.readingTheme === 'warm' || stored.readingTheme === 'green' || stored.readingTheme === 'cyan' || stored.readingTheme === 'blue' || stored.readingTheme === 'pink' || stored.readingTheme === 'red' || stored.readingTheme === 'lavender' || stored.readingTheme === 'gray' || stored.readingTheme === 'night' ? stored.readingTheme : 'cream',
        readingFont: stored.readingFont === 'sans' || stored.readingFont === 'light' || stored.readingFont === 'mono' || stored.readingFont === 'system' ? stored.readingFont : 'serif',
        readingComfort: stored.readingComfort === 'compact' || stored.readingComfort === 'spacious' ? stored.readingComfort : 'comfortable',
        appLockEnabled: stored.appLockEnabled === true,
        appLockDelaySeconds: stored.appLockDelaySeconds === 60 || stored.appLockDelaySeconds === 300 ? stored.appLockDelaySeconds : 0,
        backupReminderDays: stored.backupReminderDays === 7 || stored.backupReminderDays === 14 || stored.backupReminderDays === 30 ? stored.backupReminderDays : 0,
        locationPrivacyMode: stored.locationPrivacyMode === 'approximate' || stored.locationPrivacyMode === 'nameOnly' || stored.locationPrivacyMode === 'ask' ? stored.locationPrivacyMode : 'precise',
        exportLocationMode: stored.exportLocationMode === 'hidden' ? 'hidden' : 'include',
      };
    } catch {
      // Invalid preferences are ignored; journal data should still be exportable.
    }
  }
  return {
    format: 'shishi-journal',
    version: links.length ? 18 : includeDrafts ? 17 : 16,
    entryLinks: links.length ? links.map(link => ({ ...link, deleted: Boolean(link.deleted) })) : undefined,
    drafts,
    ...sleepBackup,
    exportedAt: new Date().toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    entries: entries.map((entry) => ({
      id: entry.id, content: entry.content, occurredAt: entry.occurred_at, createdAt: entry.created_at,
      updatedAt: entry.updated_at, deletedAt: entry.deleted_at, mood: entry.mood, weather: entry.weather, favoritedAt: entry.favorited_at,
      locationName: entry.location_name, latitude: entry.latitude, longitude: entry.longitude,
    })),
    followUps: followUps.map((item) => ({
      id: item.id, entryId: item.entry_id, content: item.content, createdAt: item.created_at,
      updatedAt: item.updated_at, deletedAt: item.deleted_at,
    })),
    images: images.map((image) => ({
      id: image.id, entryId: image.entry_id, localUri: image.uri, width: image.width, height: image.height,
      sortOrder: image.sort_order, createdAt: image.created_at, mediaType: image.media_type,
      pairedVideoLocalUri: image.paired_video_uri, duration: image.duration, thumbnailLocalUri: null,
    })),
    followUpImages: followUpImages.map((image) => ({
      id: image.id, followUpId: image.follow_up_id, localUri: image.uri, width: image.width, height: image.height,
      sortOrder: image.sort_order, createdAt: image.created_at, mediaType: image.media_type,
      pairedVideoLocalUri: image.paired_video_uri, duration: image.duration, thumbnailLocalUri: null,
    })),
    tags: tags.map((tag) => ({ entryId: tag.entry_id, label: tag.label, sortOrder: tag.sort_order })),
    mediaMetadata: mediaMetadata.map((item) => ({ id: item.id, source: item.source, capturedAt: item.captured_at, mimeType: item.mime_type, originalFilename: item.original_filename })),
    versions: versions.map((version) => ({ id: version.id, entryId: version.entry_id, content: version.content,
      occurredAt: version.occurred_at, mood: version.mood, weather: version.weather, locationName: version.location_name,
      latitude: version.latitude, longitude: version.longitude, tags: parseJsonArray<string>(version.tags_json), createdAt: version.created_at })),
    suppressedMemoryEntryIds: suppressed.map((item) => item.entry_id),
    timeCapsules: capsules.map((item) => ({ id: item.id, title: item.title, content: item.content, openAt: item.open_at, openedAt: item.opened_at, createdAt: item.created_at, updatedAt: item.updated_at, deletedAt: item.deleted_at, notificationEnabled: item.notification_enabled === 1 })),
    timeCapsuleReplies: capsuleReplies.map((item) => ({ id: item.id, capsuleId: item.capsule_id, content: item.content, createdAt: item.created_at, updatedAt: item.updated_at })),
    timeCapsuleImages: capsuleImages.map((item) => ({ id: item.id, capsuleId: item.capsule_id, localUri: item.uri, width: item.width, height: item.height, sortOrder: item.sort_order, createdAt: item.created_at, mediaType: item.media_type, pairedVideoLocalUri: item.paired_video_uri, duration: item.duration, thumbnailLocalUri: null })),
    timePixelSettings: timePixelSettings ? normalizeTimePixelSettings({ originDate: timePixelSettings.origin_date, rangeMode: timePixelSettings.range_mode, selectedYear: timePixelSettings.selected_year, endYear: timePixelSettings.end_year, unitCustomized: Boolean(timePixelSettings.unit_customized), unit: timePixelSettings.unit, colorMode: timePixelSettings.color_mode, updatedAt: timePixelSettings.updated_at }, localDateKey(new Date())) : undefined,
    timePixelCategories: timePixelCategories.map((item) => ({ id: item.id, kind: item.kind, name: item.name, colorToken: item.color_token, createdAt: item.created_at, updatedAt: item.updated_at })),
    timePixelRanges: timePixelRanges.map((item) => ({ id: item.id, kind: item.kind, categoryId: item.category_id, startDate: item.start_date, endDate: item.end_date, note: item.note, createdAt: item.created_at, updatedAt: item.updated_at })),
    metadataCatalog,
    journalTemplates,
    appPreferences,
  };
}

// Bound bridge calls and statement size. Run inside the outer restore transaction.
// Existing creation timestamps and child rows must survive updates.
async function mergeEntries(
  db: SQLiteDatabase, entries: JournalBackup['entries'], result: ImportResult, newerEntries: Set<string>,
) {
  const replaced: string[] = [];
  const width = 40; // 12 columns per row, 480 parameters at most
  for (let start = 0; start < entries.length; start += width) {
    const chunk = entries.slice(start, start + width);
    const rows = await db.getAllAsync<{ id: string; updated_at: string }>(
      `SELECT id, updated_at FROM entries WHERE id IN (${chunk.map(() => '?').join(',')})`,
      chunk.map((entry) => entry.id),
    );
    const existing = new Map(rows.map((row) => [row.id, row.updated_at]));
    const values: (string | number | null)[] = [];
    const slots: string[] = [];
    for (const entry of chunk) {
      const local = existing.get(entry.id);
      if (local !== undefined && local >= entry.updatedAt) {
        if (local > entry.updatedAt) newerEntries.add(entry.id);
        continue;
      }
      if (local === undefined) result.createdEntries++;
      else { result.updatedEntries++; replaced.push(entry.id); }
      existing.set(entry.id, entry.updatedAt);
      slots.push('(?,?,?,?,?,?,?,?,?,?,?,?)');
      values.push(entry.id, entry.content, entry.occurredAt, entry.createdAt, entry.updatedAt, entry.deletedAt,
        entry.mood ?? null, entry.weather ?? null, entry.favoritedAt ?? null,
        entry.locationName ?? null, entry.latitude ?? null, entry.longitude ?? null);
    }
    if (!slots.length) continue;
    await db.runAsync(
      `INSERT INTO entries (id, content, occurred_at, created_at, updated_at, deleted_at, mood, weather,
        favorited_at, location_name, latitude, longitude) VALUES ${slots.join(',')}
       ON CONFLICT(id) DO UPDATE SET content = excluded.content, occurred_at = excluded.occurred_at,
        updated_at = excluded.updated_at, deleted_at = excluded.deleted_at, mood = excluded.mood,
        weather = excluded.weather, favorited_at = excluded.favorited_at, location_name = excluded.location_name,
        latitude = excluded.latitude, longitude = excluded.longitude WHERE excluded.updated_at > entries.updated_at`, values,
    );
  }
  return replaced;
}

// Only a strictly newer snapshot can remove child rows. An absent list means
// the format didn't provide it. An empty list explicitly removes all items.
async function clearReplacedDetails(
  db: SQLiteDatabase, table: 'entry_tags' | 'entry_images' | 'follow_up_images',
  replaced: string[], media?: JournalBackup['images'] | JournalBackup['followUpImages'],
) {
  if (!replaced.length) return;
  const parent = table === 'follow_up_images' ? 'follow_up_id' : 'entry_id';
  // A missing original during export/restore must not erase a usable local copy.
  const incomplete = new Set<string>();
  for (const image of media ?? []) {
    if (!image.localUri || (image.mediaType === 'livePhoto' && !image.pairedVideoLocalUri)) {
      incomplete.add('entryId' in image ? image.entryId : image.followUpId);
    }
  }
  for (let i = 0; i < replaced.length; i += 400) {
    const ids = replaced.slice(i, i + 400).filter(id => !incomplete.has(id));
    if (ids.length) await db.runAsync(
      `DELETE FROM ${table} WHERE ${parent} IN (${ids.map(() => '?').join(',')})`, ids,
    );
  }
}

// A link has its own clock. Editing either diary entry must not undo an unlink.
// At the same timestamp prefer the tombstone, regardless of import order.
async function mergeEntryLinks(db: SQLiteDatabase, links: NonNullable<JournalBackup['entryLinks']>) {
  let updated = 0;
  const width = 120; // 480 bound parameters
  for (let i = 0; i < links.length; i += width) {
    const chunk = links.slice(i, i + width);
    const result = await db.runAsync(
      `INSERT INTO entry_links (left_id, right_id, updated_at, deleted) VALUES ${chunk.map(() => '(?,?,?,?)').join(',')}
       ON CONFLICT(left_id, right_id) DO UPDATE SET updated_at = excluded.updated_at, deleted = excluded.deleted
       WHERE excluded.updated_at > entry_links.updated_at
          OR (excluded.updated_at = entry_links.updated_at AND excluded.deleted > entry_links.deleted)`,
      chunk.flatMap(link => [link.leftId, link.rightId, link.updatedAt, Number(link.deleted)]),
    );
    updated += result.changes;
  }
  return updated;
}

export async function importJournalBackup(db: SQLiteDatabase, backup: JournalBackup): Promise<ImportResult> {
  validateEntryLinks(backup);
  const result: ImportResult = { createdEntries: 0, updatedEntries: 0, createdFollowUps: 0, updatedFollowUps: 0, tags: 0 };
  if (backup.sleepRecords?.length || backup.sleepRecordDeletions?.length) {
    result.createdSleepRecords = 0;
    result.updatedSleepRecords = 0;
  }
  // Use the primary connection: Android can invalidate prepared statements when
  // reads are mixed into expo-sqlite's temporary exclusive connection.
  await db.withTransactionAsync(async () => {
    const txn = db;
    // Keep attachments and tags consistent with the winning local record.
    const newerEntries = new Set<string>();
    const newerFollowUps = new Set<string>();
    const newerCapsules = new Set<string>();
    const skippedMedia = new Set<string>();
    if (backup.drafts?.length) {
      result.createdDrafts = 0;
      result.skippedDrafts = 0;
      for (const draft of backup.drafts) {
        // Drafts are unpublished work. Never overwrite an existing local draft.
        const inserted = await txn.runAsync(
          `INSERT INTO drafts (id, content, occurred_at, mood, weather, tags_json, images_json,
            location_name, latitude, longitude, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
          draft.id, draft.content, draft.occurredAt, draft.mood, draft.weather, JSON.stringify(draft.tags),
          JSON.stringify(draft.images), draft.locationName, draft.latitude, draft.longitude, draft.createdAt, draft.updatedAt,
        );
        if (inserted.changes) result.createdDrafts++;
        else result.skippedDrafts++;
      }
    }
    const replacedEntries = await mergeEntries(txn, backup.entries, result, newerEntries);
    if (backup.entryLinks) result.updatedEntryLinks = await mergeEntryLinks(txn, backup.entryLinks);
    if (backup.sleepHistoryCorrection) {
      const preservedCorrectedIds = new Set<string>();
      const correctedAt = new Date().toISOString();
      for (const replacement of backup.sleepHistoryCorrection.replacements) {
        const old = await txn.getFirstAsync<{ created_at: string; updated_at: string }>(
          'SELECT created_at, updated_at FROM sleep_records WHERE id = ?', replacement.legacyId,
        );
        // A changed timestamp means this imported row was edited in the app.
        if (old && old.updated_at !== old.created_at) {
          preservedCorrectedIds.add(replacement.correctedId);
          continue;
        }
        if (old) await txn.runAsync('DELETE FROM sleep_records WHERE id = ?', replacement.legacyId);
        await txn.runAsync(
          `INSERT INTO sleep_record_deletions (id, deleted_at) VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)`,
          replacement.legacyId, correctedAt,
        );
      }
      for (const record of backup.sleepRecords ?? []) {
        if (preservedCorrectedIds.has(record.id)) continue;
        const existing = await txn.getFirstAsync<{ id: string }>('SELECT id FROM sleep_records WHERE id = ?', record.id);
        if (existing) continue;
        // Keep records created or edited by the user for the same night.
        const sameNight = await txn.getFirstAsync<{ id: string }>('SELECT id FROM sleep_records WHERE night_date = ?', record.nightDate);
        if (sameNight) continue;
        await txn.runAsync('INSERT INTO sleep_records (id, night_date, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', record.id, record.nightDate, record.occurredAt, record.createdAt, record.updatedAt);
        if (result.createdSleepRecords !== undefined) result.createdSleepRecords += 1;
      }
    } else {
    for (const record of backup.sleepRecords ?? []) {
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM sleep_records WHERE id = ?', record.id);
      if (existing && record.updatedAt <= existing.updated_at) continue;
      const deletion = await txn.getFirstAsync<{ deleted_at: string }>('SELECT deleted_at FROM sleep_record_deletions WHERE id = ?', record.id);
      if (deletion && record.updatedAt <= deletion.deleted_at) continue;
      const sameNight = await txn.getFirstAsync<{ id: string; updated_at: string }>('SELECT id, updated_at FROM sleep_records WHERE night_date = ?', record.nightDate);
      if (sameNight && sameNight.id !== record.id && sameNight.updated_at >= record.updatedAt) continue;
      if (sameNight && sameNight.id !== record.id) {
        await txn.runAsync('DELETE FROM sleep_records WHERE id = ?', sameNight.id);
        await txn.runAsync(
          `INSERT INTO sleep_record_deletions (id, deleted_at) VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)`,
          sameNight.id, record.updatedAt,
        );
      }
      if (existing) {
        await txn.runAsync('UPDATE sleep_records SET night_date = ?, occurred_at = ?, updated_at = ? WHERE id = ?', record.nightDate, record.occurredAt, record.updatedAt, record.id);
        if (result.updatedSleepRecords !== undefined) result.updatedSleepRecords += 1;
      } else {
        await txn.runAsync('INSERT INTO sleep_records (id, night_date, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', record.id, record.nightDate, record.occurredAt, record.createdAt, record.updatedAt);
        if (result.createdSleepRecords !== undefined) result.createdSleepRecords += 1;
      }
      await txn.runAsync('DELETE FROM sleep_record_deletions WHERE id = ?', record.id);
    }
    for (const deletion of backup.sleepRecordDeletions ?? []) {
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM sleep_records WHERE id = ?', deletion.id);
      if (existing && existing.updated_at > deletion.deletedAt) {
        await txn.runAsync('DELETE FROM sleep_record_deletions WHERE id = ?', deletion.id);
        continue;
      }
      if (existing) await txn.runAsync('DELETE FROM sleep_records WHERE id = ?', deletion.id);
      await txn.runAsync(
        `INSERT INTO sleep_record_deletions (id, deleted_at) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)`,
        deletion.id, deletion.deletedAt,
      );
    }
    }
    const replacedFollowUps: string[] = [];
    for (const item of backup.followUps) {
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM entries WHERE id = ?', item.entryId);
      if (!parent) continue;
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM follow_ups WHERE id = ?', item.id);
      if (!existing) {
        await txn.runAsync(
          'INSERT INTO follow_ups (id, entry_id, content, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)',
          item.id, item.entryId, item.content, item.createdAt, item.updatedAt, item.deletedAt,
        );
        result.createdFollowUps += 1;
      } else if (item.updatedAt > existing.updated_at) {
        await txn.runAsync(
          'UPDATE follow_ups SET content = ?, updated_at = ?, deleted_at = ? WHERE id = ?',
          item.content, item.updatedAt, item.deletedAt, item.id,
        );
        result.updatedFollowUps += 1;
        replacedFollowUps.push(item.id);
      } else if (item.updatedAt < existing.updated_at) newerFollowUps.add(item.id);
    }
    await clearReplacedDetails(txn, 'entry_tags', replacedEntries);
    if (backup.version >= 6) await clearReplacedDetails(txn, 'entry_images', replacedEntries, backup.images);
    if (backup.version >= 7 && backup.followUpImages) {
      await clearReplacedDetails(txn, 'follow_up_images', replacedFollowUps, backup.followUpImages);
    }
    for (const tag of backup.tags) {
      if (newerEntries.has(tag.entryId)) continue;
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM entries WHERE id = ?', tag.entryId);
      if (!parent) continue;
      const inserted = await txn.runAsync(
        'INSERT OR IGNORE INTO entry_tags (entry_id, label, sort_order) VALUES (?, ?, ?)',
        tag.entryId, tag.label, tag.sortOrder,
      );
      result.tags += inserted.changes;
    }
    if (backup.version >= 6) for (const image of backup.images) {
      if (newerEntries.has(image.entryId)) { skippedMedia.add('entry:' + image.id); continue; }
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM entries WHERE id = ?', image.entryId);
      if (!parent || !image.localUri) continue;
      await txn.runAsync(
        `INSERT INTO entry_images (id, entry_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET uri = excluded.uri, width = excluded.width, height = excluded.height, sort_order = excluded.sort_order, media_type = excluded.media_type, paired_video_uri = CASE
           WHEN excluded.media_type = 'livePhoto' THEN COALESCE(excluded.paired_video_uri, paired_video_uri)
           ELSE excluded.paired_video_uri END, duration = excluded.duration, thumbnail_uri = excluded.thumbnail_uri`,
        image.id, image.entryId, image.localUri, image.width, image.height, image.sortOrder, image.createdAt, image.mediaType ?? 'image', image.pairedVideoLocalUri ?? null, image.duration ?? null, image.thumbnailLocalUri ?? null,
      );
    }
    if (backup.version >= 7) for (const image of backup.followUpImages ?? []) {
      if (newerFollowUps.has(image.followUpId)) { skippedMedia.add('followUp:' + image.id); continue; }
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM follow_ups WHERE id = ?', image.followUpId);
      if (!parent || !image.localUri) continue;
      await txn.runAsync(
        `INSERT INTO follow_up_images (id, follow_up_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET uri = excluded.uri, width = excluded.width, height = excluded.height, sort_order = excluded.sort_order, media_type = excluded.media_type, paired_video_uri = CASE
           WHEN excluded.media_type = 'livePhoto' THEN COALESCE(excluded.paired_video_uri, paired_video_uri)
           ELSE excluded.paired_video_uri END, duration = excluded.duration, thumbnail_uri = excluded.thumbnail_uri`,
        image.id, image.followUpId, image.localUri, image.width, image.height, image.sortOrder, image.createdAt, image.mediaType ?? 'image', image.pairedVideoLocalUri ?? null, image.duration ?? null, image.thumbnailLocalUri ?? null,
      );
    }
    for (const version of backup.versions ?? []) {
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM entries WHERE id = ?', version.entryId);
      if (!parent) continue;
      await txn.runAsync(
        `INSERT OR IGNORE INTO entry_versions (id, entry_id, content, occurred_at, mood, weather, location_name, latitude, longitude, tags_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        version.id, version.entryId, version.content, version.occurredAt, version.mood, version.weather,
        version.locationName, version.latitude, version.longitude, JSON.stringify(version.tags), version.createdAt,
      );
    }
    for (const entryId of backup.suppressedMemoryEntryIds ?? []) {
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM entries WHERE id = ?', entryId);
      if (parent) await txn.runAsync(
        'INSERT OR IGNORE INTO memory_suppressed_entries (entry_id, suppressed_at) VALUES (?, ?)', entryId, new Date().toISOString(),
      );
    }
    for (const capsule of backup.timeCapsules ?? []) {
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM time_capsules WHERE id = ?', capsule.id);
      if (existing && capsule.updatedAt < existing.updated_at) newerCapsules.add(capsule.id);
      if (!existing) await txn.runAsync('INSERT INTO time_capsules (id, title, content, open_at, opened_at, created_at, updated_at, deleted_at, notification_enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', capsule.id, capsule.title, capsule.content, capsule.openAt, capsule.openedAt, capsule.createdAt, capsule.updatedAt, capsule.deletedAt, capsule.notificationEnabled ? 1 : 0);
      else if (capsule.updatedAt > existing.updated_at) await txn.runAsync('UPDATE time_capsules SET title = ?, content = ?, open_at = ?, opened_at = ?, updated_at = ?, deleted_at = ?, notification_enabled = ? WHERE id = ?', capsule.title, capsule.content, capsule.openAt, capsule.openedAt, capsule.updatedAt, capsule.deletedAt, capsule.notificationEnabled ? 1 : 0, capsule.id);
    }
    if (backup.timeCapsules?.length) await cleanupTimeCapsuleReplyDrafts(txn);
    for (const reply of backup.timeCapsuleReplies ?? []) {
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM time_capsules WHERE id = ?', reply.capsuleId);
      if (parent) await txn.runAsync('INSERT INTO time_capsule_replies (id, capsule_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at WHERE excluded.updated_at > time_capsule_replies.updated_at', reply.id, reply.capsuleId, reply.content, reply.createdAt, reply.updatedAt);
    }
    for (const image of backup.timeCapsuleImages ?? []) {
      if (newerCapsules.has(image.capsuleId)) { skippedMedia.add('timeCapsule:' + image.id); continue; }
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM time_capsules WHERE id = ?', image.capsuleId);
      if (!parent || !image.localUri) continue;
      await txn.runAsync(`INSERT INTO time_capsule_images (id, capsule_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET uri = excluded.uri, width = excluded.width, height = excluded.height, sort_order = excluded.sort_order, media_type = excluded.media_type, paired_video_uri = excluded.paired_video_uri, duration = excluded.duration, thumbnail_uri = excluded.thumbnail_uri`, image.id, image.capsuleId, image.localUri, image.width, image.height, image.sortOrder, image.createdAt, image.mediaType ?? 'image', image.pairedVideoLocalUri ?? null, image.duration ?? null, image.thumbnailLocalUri ?? null);
    }
    const restoredTimePixelCategoryIds = new Map<string, string>();
    for (const category of backup.timePixelCategories ?? []) {
      const existing = await txn.getFirstAsync<{ updated_at: string; kind: string; name: string }>('SELECT updated_at, kind, name FROM time_pixel_categories WHERE id = ?', category.id);
      if (existing) {
        if (existing.kind !== category.kind) throw new Error('invalid-time-pixel-category-kind');
        restoredTimePixelCategoryIds.set(category.id, category.id);
        if (category.updatedAt > existing.updated_at) {
          const nameConflict = await txn.getFirstAsync<{ id: string }>(
            'SELECT id FROM time_pixel_categories WHERE kind = ? AND lower(name) = lower(?) AND id != ?', category.kind, category.name, category.id,
          );
          // A conflicting rename keeps the local name so the next export remains valid.
          await txn.runAsync(
            'UPDATE time_pixel_categories SET name = ?, color_token = ?, updated_at = ? WHERE id = ?',
            nameConflict ? existing.name : category.name, category.colorToken, category.updatedAt, category.id,
          );
        }
        continue;
      }
      const sameName = await txn.getFirstAsync<{ id: string; updated_at: string }>(
        'SELECT id, updated_at FROM time_pixel_categories WHERE kind = ? AND lower(name) = lower(?)', category.kind, category.name,
      );
      if (sameName) {
        restoredTimePixelCategoryIds.set(category.id, sameName.id);
        if (category.updatedAt > sameName.updated_at) await txn.runAsync(
          'UPDATE time_pixel_categories SET name = ?, color_token = ?, updated_at = ? WHERE id = ?',
          category.name, category.colorToken, category.updatedAt, sameName.id,
        );
      } else {
        restoredTimePixelCategoryIds.set(category.id, category.id);
        await txn.runAsync(
          'INSERT INTO time_pixel_categories (id, kind, name, color_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          category.id, category.kind, category.name, category.colorToken, category.createdAt, category.updatedAt,
        );
      }
    }
    const restoredTimePixelRanges: TimePixelRange[] = [];
    for (const range of backup.timePixelRanges ?? []) {
      const categoryId = restoredTimePixelCategoryIds.get(range.categoryId) ?? range.categoryId;
      const parent = await txn.getFirstAsync<{ kind: 'location' | 'stage' }>('SELECT kind FROM time_pixel_categories WHERE id = ?', categoryId);
      if (!parent || parent.kind !== range.kind) continue;
      restoredTimePixelRanges.push({ ...range, categoryId });
    }
    if (backup.timePixelRanges !== undefined) await mergeRestoredTimePixelRanges(txn, restoredTimePixelRanges);
    if (backup.timePixelSettings) {
      const restoredSettings = normalizeTimePixelSettings(backup.timePixelSettings, localDateKey(new Date()));
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM time_pixel_settings WHERE id = 1');
      if (!existing || backup.timePixelSettings.updatedAt > existing.updated_at) await txn.runAsync(
        `INSERT INTO time_pixel_settings (id, origin_date, range_mode, selected_year, unit, color_mode, updated_at, end_year, unit_customized)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET origin_date = excluded.origin_date, range_mode = excluded.range_mode, selected_year = excluded.selected_year, unit = excluded.unit, color_mode = excluded.color_mode, updated_at = excluded.updated_at, end_year = excluded.end_year, unit_customized = excluded.unit_customized`,
        `${restoredSettings.originDate.slice(0, 4)}-01-01`, restoredSettings.rangeMode, restoredSettings.selectedYear, restoredSettings.unit, restoredSettings.colorMode, restoredSettings.updatedAt, restoredSettings.endYear ?? null, Number(restoredSettings.unitCustomized ?? true),
      );
    }
    for (const metadata of backup.mediaMetadata ?? []) {
      if (skippedMedia.has(metadata.source + ':' + metadata.id)) continue;
      const table = metadata.source === 'entry' ? 'entry_images' : metadata.source === 'followUp' ? 'follow_up_images' : 'time_capsule_images';
      const row = await txn.getFirstAsync<{ uri: string }>(`SELECT uri FROM ${table} WHERE id = ?`, metadata.id);
      if (row?.uri) await txn.runAsync(
        `INSERT INTO media_metadata (uri, captured_at, mime_type, original_filename) VALUES (?, ?, ?, ?)
         ON CONFLICT(uri) DO UPDATE SET captured_at = excluded.captured_at, mime_type = excluded.mime_type, original_filename = excluded.original_filename`,
        row.uri, metadata.capturedAt, metadata.mimeType, metadata.originalFilename,
      );
    }
    if (backup.metadataCatalog) {
      const current = await getMetadataCatalog(txn);
      const restored: MetadataCatalog = {
        tags: [...new Set([...backup.metadataCatalog.tags, ...current.tags])],
        locations: [...new Set([...backup.metadataCatalog.locations, ...current.locations])],
        pinnedTags: [...new Set([...backup.metadataCatalog.pinnedTags, ...current.pinnedTags])].slice(0, 4),
        pinnedLocations: [...new Set([...backup.metadataCatalog.pinnedLocations, ...current.pinnedLocations])].slice(0, 4),
        locationDetails: { ...backup.metadataCatalog.locationDetails, ...current.locationDetails },
      };
      await saveMetadataCatalog(txn, restored);
    }
    if (backup.journalTemplates) {
      const currentTemplates = await getJournalTemplateSettings(txn);
      await saveJournalTemplateSettings(txn, mergeJournalTemplateSettings(currentTemplates, backup.journalTemplates));
    }
    const foreignKeyProblems = await txn.getAllAsync('PRAGMA foreign_key_check');
    const integrity = await txn.getAllAsync<{ quick_check: string }>('PRAGMA quick_check');
    if (foreignKeyProblems.length || integrity.some((row) => row.quick_check !== 'ok')) throw new Error('restore-integrity-check-failed');
  });
  publishJournalDataChange('entries', 'metadata', 'media', 'drafts', 'links', 'sleep');
  return result;
}
