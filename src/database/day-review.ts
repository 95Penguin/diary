import type { SQLiteDatabase } from 'expo-sqlite';
import { parseLocalDateKey } from '../utils/entry-time-range.ts';
import { shiftDay } from '../utils/review-navigation.ts';
import { getSleepRecordForNight } from './sleep-repository.ts';
import { statisticsFilter } from './statistics-range.ts';
import type { PeriodMoment } from './period-moments.ts';
import type { TimePixelKind } from './time-pixel-repository.ts';

export type DayPixel = { kind: TimePixelKind; name: string; color: string; note: string | null };

function dayFilters(key: string) {
  const start = parseLocalDateKey(key);
  if (!start) throw new Error('invalid-day');
  const range = { start: start.toISOString(), end: parseLocalDateKey(shiftDay(key, 1))!.toISOString() };
  return { entries: statisticsFilter(range), replies: statisticsFilter(range, true) };
}

export async function getDayReview(db: SQLiteDatabase, key: string) {
  const { entries, replies } = dayFilters(key);
  const [counts, sleep, pixels] = await Promise.all([
    db.getFirstAsync<{ entries: number; mapped: number; replies: number }>(`
      SELECT count(*) AS entries,
        count(*) FILTER (WHERE trim(e.location_name) <> '' AND e.latitude IS NOT NULL AND e.longitude IS NOT NULL) AS mapped,
        (SELECT count(*) FROM follow_ups f JOIN entries e ON e.id = f.entry_id WHERE ${replies.where}) AS replies
      FROM entries e WHERE ${entries.where}`, [...replies.params, ...entries.params]),
    getSleepRecordForNight(db, key),
    db.getAllAsync<DayPixel>(`
      SELECT r.kind, c.name, c.color_token AS color, r.note FROM time_pixel_ranges r
      JOIN time_pixel_categories c ON c.id = r.category_id
      WHERE r.start_date <= ? AND r.end_date >= ? ORDER BY r.kind, r.updated_at DESC, r.created_at DESC`, key, key),
  ]);
  return { key, entries: counts?.entries ?? 0, replies: counts?.replies ?? 0, mapped: counts?.mapped ?? 0, sleep,
    pixels: pixels.filter((item, i) => pixels.findIndex(p => p.kind === item.kind) === i) };
}

export type DayCursor = { stamp: string; kind: string; itemId: string };
const PAGE_SIZE = 24;

// A reply belongs to its creation day, even when the original is from another year.
export async function listDayMoments(db: SQLiteDatabase, key: string, cursor: DayCursor | null) {
  const { entries, replies } = dayFilters(key);
  const params = [...entries.params, ...replies.params];
  if (cursor) params.push(cursor.stamp, cursor.kind, cursor.itemId);
  const rows = await db.getAllAsync<DayCursor & { image: string | null; id: string; content: string; favorite: number; media: number }>(`
    WITH candidates AS (
      SELECT e.id, e.id AS itemId, e.occurred_at AS stamp, 'entry' AS kind
      FROM entries e WHERE ${entries.where}
      UNION ALL
      SELECT e.id, f.id, f.created_at, 'followUp' FROM follow_ups f JOIN entries e ON e.id = f.entry_id
      WHERE ${replies.where}
    ), page AS (
      SELECT * FROM candidates c WHERE NOT EXISTS
        (SELECT 1 FROM memory_suppressed_entries s WHERE s.entry_id = c.id)
        ${cursor ? 'AND (julianday(stamp), kind, itemId) < (julianday(?), ?, ?)' : ''}
      ORDER BY julianday(stamp) DESC, kind DESC, itemId DESC LIMIT ${PAGE_SIZE + 1}
    )
    SELECT p.*, CASE WHEN p.kind = 'entry' THEN
        (SELECT json_object('uri', uri, 'mediaType', media_type, 'pairedVideoUri', paired_video_uri,
          'duration', duration, 'thumbnailUri', thumbnail_uri) FROM entry_images WHERE entry_id = p.id ORDER BY sort_order, id LIMIT 1)
      ELSE
        (SELECT json_object('uri', uri, 'mediaType', media_type, 'pairedVideoUri', paired_video_uri,
          'duration', duration, 'thumbnailUri', thumbnail_uri) FROM follow_up_images WHERE follow_up_id = p.itemId ORDER BY sort_order, id LIMIT 1)
      END AS image, substr(CASE WHEN p.kind = 'entry' THEN e.content ELSE f.content END, 1, 160) AS content,
      p.kind = 'entry' AND e.favorited_at IS NOT NULL AS favorite,
      CASE WHEN p.kind = 'entry' THEN (SELECT count(*) FROM entry_images i WHERE i.entry_id = p.id)
        ELSE (SELECT count(*) FROM follow_up_images i WHERE i.follow_up_id = p.itemId) END AS media
    FROM page p JOIN entries e ON e.id = p.id LEFT JOIN follow_ups f ON p.kind = 'followUp' AND f.id = p.itemId
    ORDER BY julianday(p.stamp) DESC, p.kind DESC, p.itemId DESC`, params);
  const items = rows.slice(0, PAGE_SIZE).map((row): PeriodMoment => ({
    key, id: row.id, occurredAt: row.stamp, favorite: !!row.favorite, content: row.content,
    media: row.media, thumbnail: row.image ? JSON.parse(row.image) : null, ...(row.kind === 'entry' ? { kind: 'entry' } : { kind: 'followUp', followUpId: row.itemId }),
  }));
  const last = rows[PAGE_SIZE - 1];
  return { items, next: rows.length > PAGE_SIZE ? { stamp: last.stamp, kind: last.kind, itemId: last.itemId } : null };
}
