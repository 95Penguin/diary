import type { SQLiteDatabase } from 'expo-sqlite';

import type { EntryImage } from '@/domain/journal';
import { journalCharacters, statisticsFilter, statisticsWindow } from './statistics-range.ts';

export type AnnualReviewMoment = {
  id: string;
  label: '年初一刻' | '影像最多' | '最长记录';
  content: string;
  occurredAt: string;
  characters: number;
  media: number;
};

type Thumbnail = Pick<EntryImage, 'uri' | 'mediaType' | 'pairedVideoUri' | 'duration' | 'thumbnailUri'>;
export type AnnualMonthMoment = {
  key: string;
  id: string;
  content: string;
  occurredAt: string;
  favorite: boolean;
  media: number;
  thumbnail?: Thumbnail | null;
};

export type AnnualHighlights = { moments: AnnualReviewMoment[]; months: AnnualMonthMoment[] };

type HighlightRow = Omit<AnnualReviewMoment, 'label'> & {
  label: AnnualReviewMoment['label'] | null;
  key: string;
  favorite: number;
} & Omit<Thumbnail, 'uri' | 'mediaType'> & {
  uri: string | null;
  mediaType: Thumbnail['mediaType'] | null;
};

export async function getAnnualHighlights(
  db: SQLiteDatabase, anchor = new Date(), asOf?: Date,
): Promise<AnnualHighlights> {
  const range = statisticsWindow('year', anchor, 0, asOf);
  const filter = statisticsFilter(range);
  // Materialize just the scores once. Look up text and the first attachment
  // only after narrowing to at most three highlights and twelve months.
  const rows = await db.getAllAsync<HighlightRow>(`
    WITH scores AS MATERIALIZED (
      SELECT e.id, julianday(e.occurred_at) AS occurred, julianday(e.created_at) AS created,
        strftime('%Y-%m', e.occurred_at, 'localtime') AS month_key,
        e.favorited_at IS NOT NULL AS favorite,
        ${journalCharacters} AS characters,
        ((SELECT COUNT(*) FROM entry_images i WHERE i.entry_id = e.id)
          + (SELECT COUNT(*) FROM follow_ups f
             JOIN follow_up_images fi ON fi.follow_up_id = f.id
             WHERE f.entry_id = e.id AND f.deleted_at IS NULL
               AND julianday(f.created_at) >= julianday(?) AND julianday(f.created_at) < julianday(?))) AS media
      FROM entries e WHERE ${filter.where}
        AND NOT EXISTS (SELECT 1 FROM memory_suppressed_entries m WHERE m.entry_id = e.id)
    ),
    monthly AS (
      SELECT id, row_number() OVER (
        PARTITION BY month_key
        ORDER BY favorite DESC, (media > 0) DESC, characters DESC, occurred, created, id
      ) AS position FROM scores
    ),
    chosen(id, label, priority) AS (
      SELECT (SELECT id FROM scores ORDER BY occurred, created, id LIMIT 1), '年初一刻', 1
      UNION ALL
      SELECT (SELECT id FROM scores WHERE media > 0 ORDER BY media DESC, occurred DESC, created, id LIMIT 1), '影像最多', 2
      UNION ALL
      SELECT (SELECT id FROM scores WHERE characters > 0 ORDER BY characters DESC, occurred, created, id LIMIT 1), '最长记录', 3
      UNION ALL
      SELECT id, NULL, 4 FROM monthly WHERE position = 1
    )
    SELECT s.id, c.label, s.month_key AS key, s.favorite, s.characters, s.media,
      substr(e.content, 1, 160) AS content, e.occurred_at AS occurredAt,
      i.uri, i.media_type AS mediaType, i.paired_video_uri AS pairedVideoUri,
      i.duration, i.thumbnail_uri AS thumbnailUri
    FROM chosen c JOIN scores s ON s.id = c.id JOIN entries e ON e.id = c.id
    LEFT JOIN entry_images i ON i.rowid = (
      SELECT first.rowid FROM entry_images first WHERE first.entry_id = c.id AND c.label IS NULL
      ORDER BY first.sort_order, first.id LIMIT 1
    )
    ORDER BY c.priority, s.month_key
  `, [range.start, range.end, ...filter.params]);

  const moments: AnnualReviewMoment[] = [];
  const months: AnnualMonthMoment[] = [];
  for (const { id, label, content, occurredAt, media, characters, key, favorite, uri, mediaType,
    pairedVideoUri, duration, thumbnailUri } of rows) {
    if (label) {
      if (!moments.some(moment => moment.id === id)) {
        moments.push({ id, label, content, occurredAt, media, characters });
      }
    } else {
      const thumbnail = uri && mediaType ? { uri, mediaType, pairedVideoUri, duration, thumbnailUri } : null;
      months.push({ key, id, content, occurredAt, favorite: Boolean(favorite), media, thumbnail });
    }
  }
  return { moments, months };
}

export async function getAnnualReviewMoments(db: SQLiteDatabase, anchor = new Date(), asOf?: Date) {
  return (await getAnnualHighlights(db, anchor, asOf)).moments;
}
