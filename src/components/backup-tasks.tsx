import { useEffect, useRef } from 'react';
import { AppState, InteractionManager, Platform } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { useAppPreferences } from '@/preferences/app-preferences';
import { recordAppError } from '@/utils/app-error-log';
import { AUTOMATIC_BACKUP_INTERVAL_MS, runAutomaticBackup } from '@/utils/automatic-backup';
import { runAutomaticWebDavBackup } from '@/utils/automatic-webdav-backup';
import { syncBackupReminder } from '@/utils/backup-reminder';
import { getLastExportAt } from '@/database/journal-repository';

export function BackupTasks() {
  return <><AutomaticBackupGate /><AutomaticWebDavBackupGate /><BackupReminderGate /></>;
}

function BackupReminderGate() {
  const db = useSQLiteContext();
  const { preferences, ready } = useAppPreferences();
  const { backupReminderDays, lastBackupCheckAt } = preferences;

  useEffect(() => {
    let active = true;
    async function check() {
      if (!ready) return;
      try {
        const exportedAt = await getLastExportAt(db);
        if (active) await syncBackupReminder(backupReminderDays, exportedAt);
      } catch (error) {
        void recordAppError('backup.reminder-sync', error);
      }
    }
    void check();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void check(); });
    return () => { active = false; subscription.remove(); };
  }, [db, ready, backupReminderDays, lastBackupCheckAt]);
  return null;
}

function AutomaticBackupGate() {
  const db = useSQLiteContext();
  const { preferences, ready, updatePreferences } = useAppPreferences();
  const running = useRef(false);

  useEffect(() => {
    async function check() {
      if (
        Platform.OS !== 'android'
        || !ready
        || !preferences.automaticBackupEnabled
        || !preferences.backupDirectoryUri
        || running.current
      ) return;
      const lastTime = preferences.lastAutomaticBackupAt ? Date.parse(preferences.lastAutomaticBackupAt) : 0;
      if (Number.isFinite(lastTime) && Date.now() - lastTime < AUTOMATIC_BACKUP_INTERVAL_MS) return;
      running.current = true;
      try {
        const result = await runAutomaticBackup(db, preferences.backupDirectoryUri);
        await updatePreferences({
          lastAutomaticBackupAt: result.now,
          lastBackupSource: '自动备份',
          lastBackupCheckAt: result.now,
          lastBackupHealth: result.missingMedia ? 'warning' : 'healthy',
        });
      } catch (error) {
        void recordAppError('automatic-backup', error);
        const now = new Date().toISOString();
        await updatePreferences({ lastBackupCheckAt: now, lastBackupSource: '自动备份', lastBackupHealth: 'failed' }).catch(() => undefined);
      } finally {
        running.current = false;
      }
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const task = InteractionManager.runAfterInteractions(() => { timer = setTimeout(() => void check(), 1_000); });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check();
    });
    return () => { task.cancel(); if (timer) clearTimeout(timer); subscription.remove(); };
  }, [db, preferences.automaticBackupEnabled, preferences.backupDirectoryUri, preferences.lastAutomaticBackupAt, ready, updatePreferences]);

  return null;
}

function AutomaticWebDavBackupGate() {
  const db = useSQLiteContext();
  const { preferences, ready, updatePreferences } = useAppPreferences();
  const running = useRef(false);

  // Writing a status update must not trigger another upload after a failure.
  const { automaticWebDavBackupEnabled, webDavServerUrl, webDavUsername, webDavDirectory,
    lastWebDavBackupAt, webDavBackupIntervalDays, webDavWifiOnly, webDavBackupRetention } = preferences;
  useEffect(() => {
    async function check() {
      if (!ready || running.current || !automaticWebDavBackupEnabled) return;
      running.current = true;
      try {
        const result = await runAutomaticWebDavBackup(db, {
          automaticWebDavBackupEnabled, webDavServerUrl, webDavUsername, webDavDirectory,
          lastWebDavBackupAt, webDavBackupIntervalDays, webDavWifiOnly, webDavBackupRetention,
        });
        if (result.status === 'uploaded') await updatePreferences({
          lastWebDavBackupAt: result.now,
          lastBackupSource: '云备份',
          lastBackupCheckAt: result.now,
          lastBackupHealth: result.missingMedia ? 'warning' : 'healthy',
        });
      } catch (error) {
        await updatePreferences({ lastBackupCheckAt: new Date().toISOString(), lastBackupSource: '云备份', lastBackupHealth: 'failed' }).catch(() => undefined);
        void recordAppError('webdav.automatic-backup', new Error(error instanceof Error ? error.message : 'webdav-unknown'));
      } finally { running.current = false; }
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const task = InteractionManager.runAfterInteractions(() => { timer = setTimeout(() => void check(), 15_000); });
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void check(); });
    return () => { task.cancel(); if (timer) clearTimeout(timer); subscription.remove(); };
  }, [db, ready, updatePreferences, automaticWebDavBackupEnabled, webDavServerUrl, webDavUsername, webDavDirectory,
    lastWebDavBackupAt, webDavBackupIntervalDays, webDavWifiOnly, webDavBackupRetention]);
  return null;
}
