import type { SQLiteDatabase } from 'expo-sqlite';

const CONSENT_KEY = 'amap-privacy-consent-v1';
const PRIVACY_VERSION = '2026-07-30';

export async function hasGaodeConsent(db: SQLiteDatabase) {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM kv_store WHERE key = ?', CONSENT_KEY);
  return row?.value === PRIVACY_VERSION;
}

export function saveGaodeConsent(db: SQLiteDatabase) {
  return db.runAsync(
    `INSERT INTO kv_store (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    CONSENT_KEY, PRIVACY_VERSION,
  );
}

export function configureGaode(sdk: Pick<typeof import('expo-gaode-map').ExpoGaodeMapModule, 'setPrivacyConfig'>) {
  return sdk.setPrivacyConfig({
    hasShow: true, hasContainsPrivacy: true, hasAgree: true, privacyVersion: PRIVACY_VERSION,
  });
}
