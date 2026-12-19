import type { SQLiteDatabase } from 'expo-sqlite';

/**
 * Schema 13 is the first supported production baseline.
 *
 * Versions 1–12 were development-only schemas. They are intentionally not
 * migrated in production: data from those builds must first be exported by the
 * old build and restored through the validated ZIP backup flow.
 */
export const DATABASE_VERSION = 23;
export const DATABASE_BASELINE_VERSION = 13;

const SEARCH_INDEX_SCHEMA = `
  CREATE VIRTUAL TABLE entry_search USING fts5(entry_id UNINDEXED, content, tokenize='trigram');

  CREATE TRIGGER entry_search_entries_insert AFTER INSERT ON entries BEGIN
    INSERT INTO entry_search(rowid, entry_id, content) VALUES (new.rowid, new.id, new.content);
  END;
  CREATE TRIGGER entry_search_entries_update AFTER UPDATE OF content ON entries BEGIN
    DELETE FROM entry_search WHERE rowid = old.rowid;
    INSERT INTO entry_search(rowid, entry_id, content)
      SELECT new.rowid, new.id, new.content || ' ' ||
        COALESCE((SELECT group_concat(content, ' ') FROM follow_ups WHERE entry_id = new.id AND deleted_at IS NULL), '') || ' ' ||
        COALESCE((SELECT group_concat(label, ' ') FROM entry_tags WHERE entry_id = new.id), '');
  END;
  CREATE TRIGGER entry_search_entries_delete AFTER DELETE ON entries BEGIN
    DELETE FROM entry_search WHERE rowid = old.rowid;
  END;
  CREATE TRIGGER entry_search_follow_ups_insert AFTER INSERT ON follow_ups BEGIN
    DELETE FROM entry_search WHERE entry_id = new.entry_id;
    INSERT INTO entry_search(rowid, entry_id, content)
      SELECT e.rowid, e.id, e.content || ' ' ||
        COALESCE((SELECT group_concat(content, ' ') FROM follow_ups WHERE entry_id = e.id AND deleted_at IS NULL), '') || ' ' ||
        COALESCE((SELECT group_concat(label, ' ') FROM entry_tags WHERE entry_id = e.id), '') FROM entries e WHERE e.id = new.entry_id;
  END;
  CREATE TRIGGER entry_search_follow_ups_update AFTER UPDATE ON follow_ups BEGIN
    DELETE FROM entry_search WHERE entry_id IN (old.entry_id, new.entry_id);
    INSERT INTO entry_search(rowid, entry_id, content)
      SELECT e.rowid, e.id, e.content || ' ' ||
        COALESCE((SELECT group_concat(content, ' ') FROM follow_ups WHERE entry_id = e.id AND deleted_at IS NULL), '') || ' ' ||
        COALESCE((SELECT group_concat(label, ' ') FROM entry_tags WHERE entry_id = e.id), '') FROM entries e WHERE e.id IN (old.entry_id, new.entry_id);
  END;
  CREATE TRIGGER entry_search_follow_ups_delete AFTER DELETE ON follow_ups BEGIN
    DELETE FROM entry_search WHERE entry_id = old.entry_id;
    INSERT INTO entry_search(rowid, entry_id, content)
      SELECT e.rowid, e.id, e.content || ' ' ||
        COALESCE((SELECT group_concat(content, ' ') FROM follow_ups WHERE entry_id = e.id AND deleted_at IS NULL), '') || ' ' ||
        COALESCE((SELECT group_concat(label, ' ') FROM entry_tags WHERE entry_id = e.id), '') FROM entries e WHERE e.id = old.entry_id;
  END;
  CREATE TRIGGER entry_search_tags_insert AFTER INSERT ON entry_tags BEGIN
    DELETE FROM entry_search WHERE entry_id = new.entry_id;
    INSERT INTO entry_search(rowid, entry_id, content)
      SELECT e.rowid, e.id, e.content || ' ' ||
        COALESCE((SELECT group_concat(content, ' ') FROM follow_ups WHERE entry_id = e.id AND deleted_at IS NULL), '') || ' ' ||
        COALESCE((SELECT group_concat(label, ' ') FROM entry_tags WHERE entry_id = e.id), '') FROM entries e WHERE e.id = new.entry_id;
  END;
  CREATE TRIGGER entry_search_tags_delete AFTER DELETE ON entry_tags BEGIN
    DELETE FROM entry_search WHERE entry_id = old.entry_id;
    INSERT INTO entry_search(rowid, entry_id, content)
      SELECT e.rowid, e.id, e.content || ' ' ||
        COALESCE((SELECT group_concat(content, ' ') FROM follow_ups WHERE entry_id = e.id AND deleted_at IS NULL), '') || ' ' ||
        COALESCE((SELECT group_concat(label, ' ') FROM entry_tags WHERE entry_id = e.id), '') FROM entries e WHERE e.id = old.entry_id;
  END;
  CREATE TRIGGER entry_search_tags_update AFTER UPDATE ON entry_tags BEGIN
    DELETE FROM entry_search WHERE entry_id IN (old.entry_id, new.entry_id);
    INSERT INTO entry_search(rowid, entry_id, content)
      SELECT e.rowid, e.id, e.content || ' ' ||
        COALESCE((SELECT group_concat(content, ' ') FROM follow_ups WHERE entry_id = e.id AND deleted_at IS NULL), '') || ' ' ||
        COALESCE((SELECT group_concat(label, ' ') FROM entry_tags WHERE entry_id = e.id), '') FROM entries e WHERE e.id IN (old.entry_id, new.entry_id);
  END;
`;

const BASELINE_SCHEMA = `
  CREATE TABLE entries (
    id TEXT PRIMARY KEY NOT NULL,
    content TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    mood TEXT,
    favorited_at TEXT,
    location_name TEXT,
    latitude REAL,
    longitude REAL,
    weather TEXT
  );

  CREATE TABLE follow_ups (
    id TEXT PRIMARY KEY NOT NULL,
    entry_id TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
  );

  CREATE TABLE kv_store (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  );

  CREATE TABLE entry_images (
    id TEXT PRIMARY KEY NOT NULL,
    entry_id TEXT NOT NULL,
    uri TEXT NOT NULL,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    media_type TEXT NOT NULL DEFAULT 'image',
    paired_video_uri TEXT,
    duration INTEGER,
    thumbnail_uri TEXT,
    FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
  );

  CREATE TABLE entry_tags (
    entry_id TEXT NOT NULL,
    label TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (entry_id, label),
    FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
  );

  CREATE TABLE drafts (
    id TEXT PRIMARY KEY NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    occurred_at TEXT NOT NULL,
    mood TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    images_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    location_name TEXT,
    latitude REAL,
    longitude REAL,
    weather TEXT
  );

  CREATE TABLE entry_versions (
    id TEXT PRIMARY KEY NOT NULL,
    entry_id TEXT NOT NULL,
    content TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    mood TEXT,
    weather TEXT,
    location_name TEXT,
    latitude REAL,
    longitude REAL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
  );

  CREATE TABLE memory_suppressed_entries (
    entry_id TEXT PRIMARY KEY NOT NULL,
    suppressed_at TEXT NOT NULL,
    FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
  );

  CREATE TABLE follow_up_images (
    id TEXT PRIMARY KEY NOT NULL,
    follow_up_id TEXT NOT NULL,
    uri TEXT NOT NULL,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    media_type TEXT NOT NULL DEFAULT 'image',
    paired_video_uri TEXT,
    duration INTEGER,
    thumbnail_uri TEXT,
    FOREIGN KEY (follow_up_id) REFERENCES follow_ups(id) ON DELETE CASCADE
  );

  CREATE TABLE time_capsules (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    open_at TEXT NOT NULL,
    opened_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    notification_enabled INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE time_capsule_replies (
    id TEXT PRIMARY KEY NOT NULL,
    capsule_id TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (capsule_id) REFERENCES time_capsules(id) ON DELETE CASCADE
  );

  CREATE TABLE time_capsule_images (
    id TEXT PRIMARY KEY NOT NULL,
    capsule_id TEXT NOT NULL,
    uri TEXT NOT NULL,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    media_type TEXT NOT NULL DEFAULT 'image',
    paired_video_uri TEXT,
    duration INTEGER,
    thumbnail_uri TEXT,
    FOREIGN KEY (capsule_id) REFERENCES time_capsules(id) ON DELETE CASCADE
  );

  CREATE TABLE media_metadata (
    uri TEXT PRIMARY KEY NOT NULL,
    captured_at TEXT,
    mime_type TEXT,
    original_filename TEXT
  );

  CREATE TABLE time_pixel_categories (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('location', 'stage')),
    name TEXT NOT NULL,
    color_token TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE time_pixel_ranges (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('location', 'stage')),
    category_id TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (start_date <= end_date),
    FOREIGN KEY (category_id) REFERENCES time_pixel_categories(id) ON DELETE CASCADE
  );

  CREATE TABLE time_pixel_settings (
    id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    origin_date TEXT NOT NULL,
    range_mode TEXT NOT NULL DEFAULT 'all',
    selected_year INTEGER,
    unit TEXT NOT NULL DEFAULT 'month' CHECK (unit IN ('year', 'month', 'day')),
    color_mode TEXT NOT NULL DEFAULT 'location' CHECK (color_mode IN ('location', 'stage')),
    updated_at TEXT NOT NULL
  );

  CREATE INDEX idx_entries_occurred_at
    ON entries(occurred_at DESC) WHERE deleted_at IS NULL;
  CREATE INDEX idx_follow_ups_entry_id
    ON follow_ups(entry_id, created_at ASC) WHERE deleted_at IS NULL;
  CREATE INDEX idx_entry_images_entry_id
    ON entry_images(entry_id, sort_order ASC);
  CREATE INDEX idx_entry_tags_label
    ON entry_tags(label, entry_id);
  CREATE INDEX idx_entries_favorited_at
    ON entries(favorited_at DESC)
    WHERE deleted_at IS NULL AND favorited_at IS NOT NULL;
  CREATE INDEX idx_drafts_updated_at
    ON drafts(updated_at DESC);
  CREATE INDEX idx_entries_location_name
    ON entries(location_name, occurred_at DESC)
    WHERE deleted_at IS NULL AND location_name IS NOT NULL;
  CREATE INDEX idx_entries_weather
    ON entries(weather, occurred_at DESC)
    WHERE deleted_at IS NULL AND weather IS NOT NULL;
  CREATE INDEX idx_entry_versions_entry_id
    ON entry_versions(entry_id, created_at DESC);
  CREATE INDEX idx_follow_up_images_follow_up_id
    ON follow_up_images(follow_up_id, sort_order ASC);
  CREATE INDEX idx_entries_timeline_page
    ON entries(occurred_at DESC, created_at DESC, id DESC)
    WHERE deleted_at IS NULL;
  CREATE INDEX idx_entries_mood
    ON entries(mood, occurred_at DESC)
    WHERE deleted_at IS NULL AND mood IS NOT NULL;
  CREATE INDEX idx_follow_ups_created_at
    ON follow_ups(created_at DESC)
    WHERE deleted_at IS NULL;
  CREATE INDEX idx_entry_tags_entry_id
    ON entry_tags(entry_id, sort_order ASC);
  CREATE INDEX idx_time_capsules_open_at
    ON time_capsules(open_at ASC) WHERE deleted_at IS NULL;
  CREATE INDEX idx_time_capsule_replies_capsule_id
    ON time_capsule_replies(capsule_id, created_at ASC);
  CREATE INDEX idx_time_capsule_images_capsule_id
    ON time_capsule_images(capsule_id, sort_order ASC);
  CREATE INDEX idx_time_pixel_categories_kind
    ON time_pixel_categories(kind, created_at ASC);
  CREATE INDEX idx_time_pixel_ranges_kind_dates
    ON time_pixel_ranges(kind, start_date ASC, end_date ASC);
  CREATE INDEX idx_time_pixel_ranges_category
    ON time_pixel_ranges(category_id, start_date ASC);
  ${SEARCH_INDEX_SCHEMA}
`;

const MIGRATION_13_TO_14 = `
  CREATE INDEX IF NOT EXISTS idx_follow_ups_created_at
    ON follow_ups(created_at DESC)
    WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_entry_tags_entry_id
    ON entry_tags(entry_id, sort_order ASC);
`;

const MIGRATION_14_TO_15 = `
  CREATE TABLE time_capsules (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    open_at TEXT NOT NULL,
    opened_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX idx_time_capsules_open_at
    ON time_capsules(open_at ASC) WHERE deleted_at IS NULL;
`;

const MIGRATION_15_TO_16 = `
  ALTER TABLE time_capsules ADD COLUMN notification_enabled INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE time_capsule_replies (
    id TEXT PRIMARY KEY NOT NULL,
    capsule_id TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (capsule_id) REFERENCES time_capsules(id) ON DELETE CASCADE
  );
  CREATE INDEX idx_time_capsule_replies_capsule_id
    ON time_capsule_replies(capsule_id, created_at ASC);
`;

const MIGRATION_16_TO_17 = `
  CREATE TABLE time_capsule_images (
    id TEXT PRIMARY KEY NOT NULL,
    capsule_id TEXT NOT NULL,
    uri TEXT NOT NULL,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    media_type TEXT NOT NULL DEFAULT 'image',
    paired_video_uri TEXT,
    duration INTEGER,
    thumbnail_uri TEXT,
    FOREIGN KEY (capsule_id) REFERENCES time_capsules(id) ON DELETE CASCADE
  );
  CREATE INDEX idx_time_capsule_images_capsule_id
    ON time_capsule_images(capsule_id, sort_order ASC);
`;

const MIGRATION_17_TO_18 = `
  CREATE TABLE media_metadata (
    uri TEXT PRIMARY KEY NOT NULL,
    captured_at TEXT,
    mime_type TEXT,
    original_filename TEXT
  );
`;

const MIGRATION_18_TO_19 = `
  ${SEARCH_INDEX_SCHEMA}
  INSERT INTO entry_search(rowid, entry_id, content)
    SELECT e.rowid, e.id, e.content || ' ' ||
      COALESCE((SELECT group_concat(content, ' ') FROM follow_ups WHERE entry_id = e.id AND deleted_at IS NULL), '') || ' ' ||
      COALESCE((SELECT group_concat(label, ' ') FROM entry_tags WHERE entry_id = e.id), '')
    FROM entries e;
`;

const MIGRATION_19_TO_20 = `
  CREATE TABLE time_pixel_categories (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('location', 'stage')),
    name TEXT NOT NULL,
    color_token TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE time_pixel_ranges (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('location', 'stage')),
    category_id TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (start_date <= end_date),
    FOREIGN KEY (category_id) REFERENCES time_pixel_categories(id) ON DELETE CASCADE
  );
  CREATE TABLE time_pixel_settings (
    id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    origin_date TEXT NOT NULL,
    range_mode TEXT NOT NULL DEFAULT 'all',
    selected_year INTEGER,
    unit TEXT NOT NULL DEFAULT 'month' CHECK (unit IN ('year', 'month', 'day')),
    color_mode TEXT NOT NULL DEFAULT 'location' CHECK (color_mode IN ('location', 'stage')),
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_time_pixel_categories_kind
    ON time_pixel_categories(kind, created_at ASC);
  CREATE INDEX idx_time_pixel_ranges_kind_dates
    ON time_pixel_ranges(kind, start_date ASC, end_date ASC);
  CREATE INDEX idx_time_pixel_ranges_category
    ON time_pixel_ranges(category_id, start_date ASC);
`;

const MIGRATION_20_TO_21 = `
  ALTER TABLE time_pixel_settings ADD COLUMN end_year INTEGER;
  ALTER TABLE time_pixel_settings ADD COLUMN unit_customized INTEGER NOT NULL DEFAULT 0;
  UPDATE time_pixel_settings SET origin_date = substr(origin_date, 1, 4) || '-01-01', unit_customized = 1;
`;

const MIGRATION_21_TO_22 = `
  CREATE TABLE sleep_records (
    id TEXT PRIMARY KEY NOT NULL,
    night_date TEXT NOT NULL UNIQUE,
    occurred_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE sleep_record_deletions (
    id TEXT PRIMARY KEY NOT NULL,
    deleted_at TEXT NOT NULL
  );
`;

const MIGRATION_22_TO_23 = `
  CREATE TABLE entry_links (
    left_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    right_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    updated_at TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
    PRIMARY KEY (left_id, right_id),
    CHECK (left_id < right_id)
  );
  CREATE INDEX idx_entry_links_right ON entry_links(right_id, left_id);
`;

export async function migrateDatabase(db: SQLiteDatabase) {
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const result = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const currentVersion = result?.user_version ?? 0;

  if (currentVersion > DATABASE_VERSION) {
    throw new Error(`数据库来自更新版本（${currentVersion}），请升级应用后再打开`);
  }
  if (currentVersion > 0 && currentVersion < DATABASE_BASELINE_VERSION) {
    throw new Error(
      `不再支持开发期数据库版本（${currentVersion}）。请先用旧版本导出 ZIP 备份，再安装当前版本并恢复`,
    );
  }
  if (currentVersion === DATABASE_VERSION) return;

  await db.execAsync('BEGIN IMMEDIATE');
  try {
    if (currentVersion === 0) {
      await db.execAsync(BASELINE_SCHEMA);
    } else if (currentVersion >= DATABASE_BASELINE_VERSION && currentVersion <= 22) {
      if (currentVersion === 13) await db.execAsync(MIGRATION_13_TO_14);
      if (currentVersion <= 14) await db.execAsync(MIGRATION_14_TO_15);
      if (currentVersion <= 15) await db.execAsync(MIGRATION_15_TO_16);
      if (currentVersion <= 16) await db.execAsync(MIGRATION_16_TO_17);
      if (currentVersion <= 17) await db.execAsync(MIGRATION_17_TO_18);
      if (currentVersion <= 18) await db.execAsync(MIGRATION_18_TO_19);
      if (currentVersion <= 19) await db.execAsync(MIGRATION_19_TO_20);
    } else {
      throw new Error(`没有可用的数据库迁移路径：${currentVersion} → ${DATABASE_VERSION}`);
    }
    if (currentVersion <= 20) await db.execAsync(MIGRATION_20_TO_21);
    if (currentVersion <= 21) await db.execAsync(MIGRATION_21_TO_22);
    await db.execAsync(MIGRATION_22_TO_23);
    await db.execAsync(`PRAGMA user_version = ${DATABASE_VERSION}; COMMIT`);
  } catch (error) {
    try {
      await db.execAsync('ROLLBACK');
    } catch {
      // A failed statement can already have ended the transaction.
    }
    throw error;
  }
}
