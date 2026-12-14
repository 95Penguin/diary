import type { SQLiteDatabase } from 'expo-sqlite';

export type LocationCategory = '家' | '学校' | '工作' | '旅行' | '常去' | '想再去';
export type LocationDetail = { address: string; latitude: number | null; longitude: number | null; category?: LocationCategory | null; favorite?: boolean };
export type MetadataCatalog = { tags: string[]; locations: string[]; pinnedTags: string[]; pinnedLocations: string[]; locationDetails: Record<string, LocationDetail> };

function emptyMetadataCatalog(): MetadataCatalog {
  return { tags: [], locations: [], pinnedTags: [], pinnedLocations: [], locationDetails: {} };
}

export async function getMetadataCatalog(db: SQLiteDatabase): Promise<MetadataCatalog> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'metadata-catalog'");
  if (!row) return emptyMetadataCatalog();
  try {
    const value = JSON.parse(row.value) as Partial<MetadataCatalog>;
    return {
      tags: Array.isArray(value.tags) ? value.tags : [],
      locations: Array.isArray(value.locations) ? value.locations : [],
      pinnedTags: Array.isArray(value.pinnedTags) ? value.pinnedTags : [],
      pinnedLocations: Array.isArray(value.pinnedLocations) ? value.pinnedLocations : [],
      locationDetails: value.locationDetails && typeof value.locationDetails === 'object' ? value.locationDetails : {},
    };
  } catch { return emptyMetadataCatalog(); }
}

export async function saveMetadataCatalog(db: SQLiteDatabase, catalog: MetadataCatalog) {
  await db.runAsync(
    `INSERT INTO kv_store (key, value) VALUES ('metadata-catalog', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    JSON.stringify(catalog),
  );
}
