import type { SQLiteDatabase } from 'expo-sqlite';

import type { AnnualMonthMoment } from './annual-highlights.ts';
import { statisticsFilter, type StatisticsRange } from './statistics-range.ts';

export type PeriodMoment = AnnualMonthMoment & {
  followUpId?: string;
  kind: 'entry' | 'followUp';
  thumbnail: AnnualMonthMoment['thumbnail'];
};

type Thumbnail = NonNullable<PeriodMoment['thumbnail']>;
type MomentRow = Omit<PeriodMoment, 'favorite' | 'thumbnail'> & Omit<Thumbnail, 'uri' | 'mediaType'> & {
  favorite: number;
  uri: string | null;
  mediaType: Thumbnail['mediaType'] | null;
};

export async function getPeriodMoments(db: SQLiteDatabase, range: StatisticsRange): Promise<PeriodMoment[]> {
  const entries = statisticsFilter(range);
  const followUps = statisticsFilter(range, true);
  // Rank only metadata. A follow-up links to its parent but never borrows
  // the parent's date, favorite status, text or images for the preview.
  const rows = await db.getAllAsync<MomentRow>(`
    WITH candidates AS (
      SELECT e.id, NULL AS reply_id, e.occurred_at AS stamp, e.created_at AS created,
        e.favorited_at IS NOT NULL AS favorite,
        EXISTS (SELECT 1 FROM entry_images i WHERE i.entry_id = e.id) AS has_media
      FROM entries e WHERE ${entries.where}
      UNION ALL
      SELECT e.id, f.id, f.created_at, f.created_at, 0, 0
      FROM follow_ups f JOIN entries e ON e.id = f.entry_id WHERE ${followUps.where}
    ), ranked AS (
      SELECT id, reply_id, stamp, favorite, date(stamp, 'localtime') AS day,
        row_number() OVER (
          PARTITION BY date(stamp, 'localtime')
          ORDER BY (reply_id IS NOT NULL), favorite DESC, has_media DESC,
            julianday(stamp) DESC, julianday(created) DESC, id, reply_id
        ) AS position
      FROM candidates c
      WHERE NOT EXISTS (SELECT 1 FROM memory_suppressed_entries m WHERE m.entry_id = c.id)
    )
    SELECT r.day AS key, r.id, r.reply_id AS followUpId, r.stamp AS occurredAt, r.favorite,
      CASE WHEN r.reply_id IS NULL THEN 'entry' ELSE 'followUp' END AS kind,
      CASE WHEN r.reply_id IS NULL THEN substr(e.content, 1, 160) ELSE substr(f.content, 1, 160) END AS content,
      CASE WHEN r.reply_id IS NULL THEN (SELECT COUNT(*) FROM entry_images a WHERE a.entry_id = r.id)
        ELSE 0 END AS media,
      i.uri, i.media_type AS mediaType, i.paired_video_uri AS pairedVideoUri,
      i.duration, i.thumbnail_uri AS thumbnailUri
    FROM ranked r JOIN entries e ON e.id = r.id
    LEFT JOIN follow_ups f ON f.id = r.reply_id
    LEFT JOIN entry_images i ON i.rowid = (
      SELECT first.rowid FROM entry_images first WHERE first.entry_id = r.id AND r.reply_id IS NULL
      ORDER BY first.sort_order, first.id LIMIT 1
    )
    WHERE r.position = 1 ORDER BY r.day
  `, [...entries.params, ...followUps.params]);

  return rows.map(({ followUpId, favorite, uri, mediaType, pairedVideoUri, duration, thumbnailUri, ...moment }) => ({
    ...moment,
    ...(followUpId && { followUpId }),
    favorite: Boolean(favorite),
    thumbnail: uri && mediaType ? { uri, mediaType, pairedVideoUri, duration, thumbnailUri } : null,
  }));
}
