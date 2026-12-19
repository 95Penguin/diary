import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { colors } from '@/theme/tokens';
import { Platform, useColorScheme } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { finishStartupMetric, startupTimer } from '@/utils/startup-performance';

export type ThemeMode = 'system' | 'light' | 'dark';
export type FontSizeMode = 'verySmall' | 'small' | 'standard' | 'large' | 'veryLarge';
export type ReadingThemeName = 'cream' | 'white' | 'warm' | 'green' | 'cyan' | 'blue' | 'pink' | 'red' | 'lavender' | 'gray' | 'night';
export type ReadingFontName = 'serif' | 'sans' | 'light' | 'mono' | 'system';
export type ReadingComfortName = 'compact' | 'comfortable' | 'spacious';
export type BackupReminderDays = 0 | 7 | 14 | 30;
export type BackupHealth = 'healthy' | 'warning' | 'failed' | null;
export type AppLockDelaySeconds = 0 | 60 | 300;
export type LocationPrivacyMode = 'precise' | 'approximate' | 'nameOnly' | 'ask';
export type ExportLocationMode = 'include' | 'hidden';
export type ImageSaveQuality = 'original' | 'high' | 'compact';
export type WebDavBackupIntervalDays = 1 | 3 | 7;
export type WebDavBackupRetention = 0 | 5 | 10 | 20;
export type AppPreferences = {
  nickname: string;
  signature: string;
  avatarUri: string | null;
  themeMode: ThemeMode;
  fontSize: FontSizeMode;
  readingTheme: ReadingThemeName;
  readingFont: ReadingFontName;
  readingComfort: ReadingComfortName;
  appLockEnabled: boolean;
  appLockDelaySeconds: AppLockDelaySeconds;
  backupReminderDays: BackupReminderDays;
  lastBackupCheckAt: string | null;
  lastBackupHealth: BackupHealth;
  lastBackupSource: '目录备份' | '自动备份' | '云备份' | null;
  backupDirectoryUri: string | null;
  backupDirectoryLabel: string | null;
  automaticBackupEnabled: boolean;
  lastAutomaticBackupAt: string | null;
  webDavServerUrl: string;
  webDavUsername: string;
  webDavDirectory: string;
  lastWebDavBackupAt: string | null;
  automaticWebDavBackupEnabled: boolean;
  webDavWifiOnly: boolean;
  webDavBackupIntervalDays: WebDavBackupIntervalDays;
  webDavBackupRetention: WebDavBackupRetention;
  locationPrivacyMode: LocationPrivacyMode;
  exportLocationMode: ExportLocationMode;
  imageSaveQuality: ImageSaveQuality;
};

const defaults: AppPreferences = {
  nickname: '拾时',
  signature: '把日子慢慢收好。',
  avatarUri: null,
  themeMode: 'system',
  fontSize: 'standard',
  readingTheme: 'cream',
  readingFont: 'serif',
  readingComfort: 'comfortable',
  appLockEnabled: false,
  appLockDelaySeconds: 0,
  backupReminderDays: 0,
  lastBackupCheckAt: null,
  lastBackupHealth: null,
  lastBackupSource: null,
  backupDirectoryUri: null,
  backupDirectoryLabel: null,
  automaticBackupEnabled: false,
  lastAutomaticBackupAt: null,
  webDavServerUrl: '',
  webDavUsername: '',
  webDavDirectory: '拾时备份',
  lastWebDavBackupAt: null,
  automaticWebDavBackupEnabled: false,
  webDavWifiOnly: true,
  webDavBackupIntervalDays: 1,
  webDavBackupRetention: 10,
  locationPrivacyMode: 'precise',
  exportLocationMode: 'include',
  imageSaveQuality: 'high',
};
export const readingThemes = {
  cream: { label: '米白', background: '#FFFDF8', surface: '#F4F6F2', text: '#27332E', secondary: '#63726B', border: '#E7EBE6' },
  white: { label: '纯白', background: '#FFFFFF', surface: '#F5F5F3', text: '#222825', secondary: '#646E68', border: '#E8EAE8' },
  warm: { label: '淡黄', background: '#FFFCF2', surface: '#FAF4E4', text: '#39362F', secondary: '#706859', border: '#F0E9D9' },
  green: { label: '浅绿', background: '#F1F7F1', surface: '#E4EEE5', text: '#26372D', secondary: '#576C61', border: '#D9E7DC' },
  cyan: { label: '青色', background: '#F2FAF9', surface: '#E3F2F0', text: '#243A38', secondary: '#536D6A', border: '#D3E7E4' },
  blue: { label: '浅蓝', background: '#F4F9FD', surface: '#E8F2F9', text: '#293841', secondary: '#546B78', border: '#D8E8F2' },
  pink: { label: '浅粉', background: '#FFF8FA', surface: '#FBEAF0', text: '#3E3035', secondary: '#775F69', border: '#F0DCE4' },
  red: { label: '浅红', background: '#FFF8F6', surface: '#F9EAE6', text: '#432F2C', secondary: '#795F59', border: '#EFDAD4' },
  lavender: { label: '浅紫', background: '#FAF8FD', surface: '#EFEAF7', text: '#383143', secondary: '#6B607A', border: '#E3DDEE' },
  gray: { label: '浅灰', background: '#F3F4F2', surface: '#E8EAE7', text: '#292E2B', secondary: '#606A64', border: '#DDE0DC' },
  night: { label: '夜间', background: '#151A17', surface: '#232B26', text: '#EDF2EF', secondary: '#AAB6AF', border: '#344039' },
} as const;
type ReadingBodyStyle = { color: string; lineHeightMultiplier: number; letterSpacing: number };
type PreferencesContextValue = { preferences: AppPreferences; ready: boolean; isDark: boolean; fontScale: number; readingTheme: (typeof readingThemes)[ReadingThemeName] & { accent: string; accentSoft: string; danger: string; dangerSoft: string; warning: string }; readingFontFamily: string | undefined; readingBodyStyle: ReadingBodyStyle; updatePreferences: (patch: Partial<AppPreferences>) => Promise<void> };
const PreferencesContext = createContext<PreferencesContextValue | null>(null);

function blendHex(foreground: string, background: string, backgroundRatio: number) {
  const channel = (value: string, offset: number) => Number.parseInt(value.slice(offset, offset + 2), 16);
  const blended = [1, 3, 5].map((offset) => Math.round(channel(foreground, offset) * (1 - backgroundRatio) + channel(background, offset) * backgroundRatio));
  return `#${blended.map((value) => value.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

export function AppPreferencesProvider({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();
  const systemScheme = useColorScheme();
  const [preferences, setPreferences] = useState(defaults);
  const [ready, setReady] = useState(false);
  const latest = useRef(defaults);
  const writes = useRef(Promise.resolve());

  useEffect(() => {
    let active = true;
    const startedAt = startupTimer();
    void db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'app-preferences'").then((row) => {
      if (!active || !row) return;
      try {
        const stored = JSON.parse(row.value) as Partial<AppPreferences>;
        if (
          stored.readingFont === ('classic' as ReadingFontName)
          || stored.readingFont === ('rounded' as ReadingFontName)
          || stored.readingFont === ('medium' as ReadingFontName)
        ) stored.readingFont = 'sans';
        latest.current = { ...defaults, ...stored };
        // Older releases also marked a dismissed share or a ZIP inspection as a backup.
        if (!stored.lastBackupSource) latest.current.lastBackupHealth = null;
        setPreferences(latest.current);
      } catch { /* Keep defaults. */ }
    }).finally(() => {
      finishStartupMetric('preferences', startedAt);
      if (active) setReady(true);
    });
    return () => { active = false; };
  }, [db]);


  const updatePreferences = useCallback((patch: Partial<AppPreferences>) => {
    // A background backup can finish while the user is changing another preference.
    const write = writes.current.then(async () => {
      const next = { ...latest.current, ...patch };
      await db.runAsync(
        `INSERT INTO kv_store (key, value) VALUES ('app-preferences', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`, JSON.stringify(next),
      );
      latest.current = next;
      setPreferences(next);
    });
    writes.current = write.catch(() => undefined);
    return write;
  }, [db]);

  const value = useMemo<PreferencesContextValue>(() => {
    const night = preferences.readingTheme === 'night';
    const readingTheme = {
      ...(readingThemes[preferences.readingTheme] ?? readingThemes.cream),
      accent: night ? '#98CFB6' : colors.primary,
      accentSoft: night ? '#2D443A' : colors.primarySoft,
      danger: night ? '#FFA9A1' : colors.danger,
      dangerSoft: night ? '#492E30' : '#F8E9E6',
      warning: night ? '#F2C37C' : '#905F1A',
    };
    const comfort = preferences.readingComfort ?? 'comfortable';
    return {
    preferences, ready,
    isDark: preferences.themeMode === 'dark' || (preferences.themeMode === 'system' && systemScheme === 'dark'),
    fontScale: preferences.fontSize === 'verySmall' ? 0.82 : preferences.fontSize === 'small' ? 0.92 : preferences.fontSize === 'large' ? 1.15 : preferences.fontSize === 'veryLarge' ? 1.3 : 1,
    readingTheme,
    readingFontFamily: preferences.readingFont === 'serif'
      ? Platform.select({ ios: 'Noto Serif SC', android: 'ShishiSerif', web: 'ShishiSerif', default: 'serif' })
      : preferences.readingFont === 'sans'
        ? Platform.select({ ios: 'Noto Sans SC', android: 'ShishiSans', web: 'ShishiSans', default: 'sans-serif' })
        : preferences.readingFont === 'light'
          ? Platform.select({ ios: 'Avenir Next', android: 'sans-serif-light', default: 'sans-serif' })
          : preferences.readingFont === 'mono'
            ? Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' })
            : undefined,
    readingBodyStyle: comfort === 'compact'
      ? { color: readingTheme.text, lineHeightMultiplier: 1, letterSpacing: 0 }
      : comfort === 'spacious'
        ? { color: blendHex(readingTheme.text, readingTheme.background, 0.2), lineHeightMultiplier: 1.17, letterSpacing: 0.3 }
        : { color: blendHex(readingTheme.text, readingTheme.background, 0.12), lineHeightMultiplier: 1.09, letterSpacing: 0.15 },
    updatePreferences,
  }; }, [preferences, ready, systemScheme, updatePreferences]);
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function useAppPreferences() {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error('useAppPreferences must be used inside AppPreferencesProvider');
  return value;
}
