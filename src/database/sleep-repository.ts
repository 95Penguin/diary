import type { SQLiteDatabase } from 'expo-sqlite';

import { localDateKey } from '../utils/entry-time-range.ts';
import { publishJournalDataChange } from '../utils/journal-data-events.ts';

export type SleepRecord = { id: string; nightDate: string; occurredAt: string; createdAt: string; updatedAt: string };
type SleepRecordRow = { id: string; night_date: string; occurred_at: string; created_at: string; updated_at: string };

function mapRecord(row: SleepRecordRow): SleepRecord {
  return { id: row.id, nightDate: row.night_date, occurredAt: row.occurred_at, createdAt: row.created_at, updatedAt: row.updated_at };
}

export const SLEEP_DAY_START_HOUR = 12;

export function sleepNightDate(date: Date) {
  const night = new Date(date);
  if (night.getHours() < SLEEP_DAY_START_HOUR) night.setDate(night.getDate() - 1);
  return localDateKey(night);
}

function createId() { return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; }

export async function listSleepRecords(db: SQLiteDatabase, startDate?: string, endDate?: string) {
  const rows = startDate && endDate
    ? await db.getAllAsync<SleepRecordRow>('SELECT id, night_date, occurred_at, created_at, updated_at FROM sleep_records WHERE night_date >= ? AND night_date < ? ORDER BY night_date DESC', startDate, endDate)
    : await db.getAllAsync<SleepRecordRow>('SELECT id, night_date, occurred_at, created_at, updated_at FROM sleep_records ORDER BY night_date DESC');
  return rows.map(mapRecord);
}

// Shared by the full export and the lightweight pre-correction snapshot.
export async function readSleepBackup(db: SQLiteDatabase) {
  const rows = await db.getAllAsync<SleepRecordRow>(
    'SELECT id, night_date, occurred_at, created_at, updated_at FROM sleep_records ORDER BY night_date ASC',
  );
  const deletions = await db.getAllAsync<{ id: string; deleted_at: string }>(
    'SELECT id, deleted_at FROM sleep_record_deletions ORDER BY deleted_at ASC',
  );
  return {
    sleepRecords: rows.map(mapRecord),
    sleepRecordDeletions: deletions.map((item) => ({ id: item.id, deletedAt: item.deleted_at })),
  };
}

export async function getLatestSleepRecords(db: SQLiteDatabase, limit = 7) {
  const rows = await db.getAllAsync<SleepRecordRow>('SELECT id, night_date, occurred_at, created_at, updated_at FROM sleep_records ORDER BY night_date DESC LIMIT ?', limit);
  return rows.map(mapRecord);
}

export async function getSleepRecordForNight(db: SQLiteDatabase, nightDate: string) {
  const row = await db.getFirstAsync<SleepRecordRow>('SELECT id, night_date, occurred_at, created_at, updated_at FROM sleep_records WHERE night_date = ?', nightDate);
  return row ? mapRecord(row) : null;
}

export async function getSleepRecordBounds(db: SQLiteDatabase) {
  return db.getFirstAsync<{ first_date: string | null; last_date: string | null }>('SELECT MIN(night_date) AS first_date, MAX(night_date) AS last_date FROM sleep_records');
}

export async function getSleepRecordMonthCounts(db: SQLiteDatabase) {
  const rows = await db.getAllAsync<{ month: string; count: number }>(
    'SELECT substr(night_date, 1, 7) AS month, COUNT(*) AS count FROM sleep_records GROUP BY substr(night_date, 1, 7) ORDER BY month DESC',
  );
  return Object.fromEntries(rows.map((row) => [row.month, row.count])) as Record<string, number>;
}

export async function saveSleepRecord(db: SQLiteDatabase, occurredAt: string, id?: string) {
  const date = new Date(occurredAt);
  if (Number.isNaN(date.getTime())) throw new Error('invalid-sleep-time');
  const now = new Date().toISOString();
  const nightDate = sleepNightDate(date);
  const existing = id
    ? await db.getFirstAsync<{ id: string; created_at: string }>('SELECT id, created_at FROM sleep_records WHERE id = ?', id)
    : await getSleepRecordForNight(db, nightDate);
  if (id && !existing) throw new Error('sleep-record-not-found');
  const recordId = existing?.id ?? createId();
  if (existing) {
    await db.runAsync('UPDATE sleep_records SET night_date = ?, occurred_at = ?, updated_at = ? WHERE id = ?', nightDate, date.toISOString(), now, recordId);
  } else {
    await db.runAsync('INSERT INTO sleep_records (id, night_date, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', recordId, nightDate, date.toISOString(), now, now);
  }
  publishJournalDataChange('sleep');
  return getSleepRecordForNight(db, nightDate);
}

export async function createSleepRecord(db: SQLiteDatabase, occurredAt: string) {
  const date = new Date(occurredAt);
  if (Number.isNaN(date.getTime())) throw new Error('invalid-sleep-time');
  const nightDate = sleepNightDate(date);
  const now = new Date().toISOString();
  await db.runAsync(
    'INSERT INTO sleep_records (id, night_date, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    createId(), nightDate, date.toISOString(), now, now,
  );
  publishJournalDataChange('sleep');
  return getSleepRecordForNight(db, nightDate);
}

export async function deleteSleepRecord(db: SQLiteDatabase, id: string) {
  const now = new Date().toISOString();
  let deleted = false;
  await db.withTransactionAsync(async () => {
    const row = await db.getFirstAsync<{ id: string }>('SELECT id FROM sleep_records WHERE id = ?', id);
    if (!row) return;
    await db.runAsync('DELETE FROM sleep_records WHERE id = ?', id);
    await db.runAsync(
      `INSERT INTO sleep_record_deletions (id, deleted_at) VALUES (?, ?)
       ON CONFLICT(id) DO UPDATE SET deleted_at = excluded.deleted_at`,
      id, now,
    );
    deleted = true;
  });
  if (deleted) publishJournalDataChange('sleep');
}
