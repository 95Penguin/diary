import { SectionTitle, settingsLayout, SettingChoice, SettingRow } from '@/components/ui/settings';
import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Modal } from '@/components/ui/modal';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';

import { createJournalExport, getJournalStats, getLastExportAt, getLegacyExportAt, importJournalBackup, listReferencedMediaUris, recordVerifiedBackup } from '@/database/journal-repository';
import { BackupPassword } from '@/components/backup-password';
import { backupIssue, getBackupOptions, getBackupPolicy, updateBackupOptions, type BackupOptions } from '@/utils/backup-options';
import { verifiedBackup, deleteGeneratedArchive } from '@/utils/verified-backup';
import { draftMediaCount } from '@/utils/backup-drafts';
import { SnapshotList } from '@/components/snapshot-list';
import { showAppDialog } from '@/components/app-dialog-host';
import type { JournalBackup, JournalStats } from '@/domain/journal';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { exportBackupUri } from '@/utils/backup-export';
import { materializeBackupImages } from '@/utils/backup-images';
import { parseJournalBackup } from '@/utils/backup-import';
import { inspectZipBackupFile, materializeZipBackupFile, storeRecoverySnapshotFile } from '@/utils/backup-zip';
import { formatShortDateTime } from '@/utils/date';
import { deleteJournalImage } from '@/utils/image-storage';
import { useAppPreferences, type BackupReminderDays } from '@/preferences/app-preferences';
import { setBackupReminder, syncBackupReminder } from '@/utils/backup-reminder';
import { chooseBackupDirectory, saveBackupFileToDirectory } from '@/utils/backup-directory';
import { AUTOMATIC_BACKUP_RETENTION } from '@/utils/automatic-backup';
import { recordAppError } from '@/utils/app-error-log';
import { syncTimeCapsuleNotifications } from '@/utils/time-capsule-notifications';
import { withBackupOperation } from '@/utils/backup-operation';

const EMPTY_STATS: JournalStats = { entries: 0, followUps: 0, images: 0, deleted: 0 };
type OperationProgress = { label: string; value: number } | null;
type GeneratedArchive = Awaited<ReturnType<typeof verifiedBackup>>;

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function isSleepOnlyBackup(backup: JournalBackup) {
  const catalog = backup.metadataCatalog;
  const hasCatalogData = Boolean(catalog && (
    catalog.tags.length || catalog.locations.length || catalog.pinnedTags.length
    || catalog.pinnedLocations.length || Object.keys(catalog.locationDetails).length
  ));
  const hasOtherData = backup.drafts?.length || backup.entries.length || backup.followUps.length || backup.tags.length
    || backup.images.length || backup.followUpImages?.length || backup.timeCapsules?.length
    || backup.timeCapsuleReplies?.length || backup.timeCapsuleImages?.length || backup.versions?.length
    || backup.suppressedMemoryEntryIds?.length || backup.timePixelCategories?.length
    || backup.timePixelRanges?.length || backup.mediaMetadata?.length || backup.timePixelSettings
    || backup.journalTemplates || backup.appPreferences || hasCatalogData;
  return !hasOtherData && Boolean(backup.sleepRecords?.length || backup.sleepRecordDeletions?.length);
}

async function storeSleepCorrectionSnapshot(backup: JournalBackup) {
  const snapshot: JournalBackup = {
    format: 'shishi-journal', version: 16, exportedAt: new Date().toISOString(), timezone: backup.timezone,
    entries: [], followUps: [], images: [], tags: [],
    sleepRecords: backup.sleepRecords ?? [], sleepRecordDeletions: backup.sleepRecordDeletions ?? [],
  };
  const directory = new Directory(Paths.document, 'recovery-snapshots');
  directory.create({ idempotent: true, intermediates: true });
  const file = new File(directory, `sleep-before-correction-${Date.now()}.json`);
  file.create({ intermediates: true });
  try {
    file.write(JSON.stringify(snapshot));
    const verified = parseJournalBackup(await file.text());
    if (verified.sleepRecords?.length !== snapshot.sleepRecords?.length || verified.sleepRecordDeletions?.length !== snapshot.sleepRecordDeletions?.length) throw new Error('recovery-snapshot-verification-failed');
    return { uri: file.uri, size: file.size, retained: 1 };
  } catch (error) {
    if (file.exists) file.delete();
    throw error;
  }
}

export default function BackupScreen() {
  const db = useSQLiteContext();
  const { cloudBackupUri } = useLocalSearchParams<{ cloudBackupUri?: string }>();
  const { preferences, readingTheme, updatePreferences } = useAppPreferences();
  const [stats, setStats] = useState(EMPTY_STATS);
  const [legacyExport, setLegacyExport] = useState<string | null>(null);
  const [snapshotRevision, setSnapshotRevision] = useState(0);
  const [lastExportAt, setLastExportAt] = useState<string | null>(null);
  const [reminderStatus, setReminderStatus] = useState<{ permitted: boolean; nextAt: string | null } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pendingBackup, setPendingBackup] = useState<JournalBackup | null>(null);
  const [pendingZipUri, setPendingZipUri] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [operationProgress, setOperationProgress] = useState<OperationProgress>(null);
  const [advancedVisible, setAdvancedVisible] = useState(false);
  const [options, setOptions] = useState<BackupOptions | null>(null);
  const [optionWarning, setOptionWarning] = useState('');
  const [passwordPrompt, setPasswordPrompt] = useState<'setup' | { uri: string; check: boolean } | null>(null);
  const [checking, setChecking] = useState(false);
  const zipPassword = useRef<string | undefined>(undefined);
  const busy = exporting || importing || checking || Boolean(passwordPrompt);
  const opening = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; zipPassword.current = undefined; };
  }, []);

  const deleteCloudDownload = useCallback((uri: string | null) => {
    if (!uri || uri !== cloudBackupUri || !uri.startsWith('file://')) return;
    try {
      const file = new File(uri);
      if (file.parentDirectory.uri === Paths.cache.uri && /^webdav-\d+-[a-z0-9]+\.zip$/.test(file.name) && file.exists) file.delete();
    } catch { /* Cache cleanup is best-effort. */ }
  }, [cloudBackupUri]);

  const clearPendingBackup = useCallback(() => {
    zipPassword.current = undefined;
    deleteCloudDownload(pendingZipUri);
    setPendingBackup(null);
    setPendingZipUri(null);
  }, [deleteCloudDownload, pendingZipUri]);

  const dismissPendingBackup = useCallback(() => {
    // Android back and backdrop taps must not remove the ZIP while restore is
    // still streaming media out of it.
    if (!importing) clearPendingBackup();
  }, [clearPendingBackup, importing]);

  const statusRequest = useRef(0);
  const load = useCallback(async () => {
    const request = ++statusRequest.current;
    const [nextStats, exportedAt, legacy, settings] = await Promise.all([
      getJournalStats(db), getLastExportAt(db), getLegacyExportAt(db), getBackupOptions(db).catch(() => null),
    ]);
    const warning = !settings ? '无法读取备份选项，请重新打开本页。' : settings.encrypted
      ? await getBackupPolicy(db).then(() => '', (error) => backupIssue(error) ?? '无法读取备份密码，请重新设置。') : '';
    if (request !== statusRequest.current) return;
    setOptionWarning(warning);
    setOptions(settings);
    setLegacyExport(legacy);
    setStats(nextStats);
    setLastExportAt(exportedAt);
    try {
      const status = await syncBackupReminder(preferences.backupReminderDays, exportedAt);
      if (request === statusRequest.current) setReminderStatus(status);
    } catch (error) {
      void recordAppError('backup.reminder-status', error);
      if (request === statusRequest.current) setReminderStatus({ permitted: false, nextAt: null });
    }
  }, [db, preferences.backupReminderDays]);
  useFocusEffect(useCallback(() => {
    const reload = () => void load().catch((error) => void recordAppError('backup.load', error));
    reload();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') reload(); });
    return () => subscription.remove();
  }, [load]));
  const previousCheck = useRef(preferences.lastBackupCheckAt);
  useEffect(() => {
    if (previousCheck.current === preferences.lastBackupCheckAt) return;
    const frame = requestAnimationFrame(() => {
      previousCheck.current = preferences.lastBackupCheckAt;
      void load().catch((error) => void recordAppError('backup.load', error));
    });
    return () => cancelAnimationFrame(frame);
  }, [load, preferences.lastBackupCheckAt]);

  const openZip = useCallback(async (uri: string, check = false, password?: string) => {
    if (opening.current) return;
    opening.current = true;
    setChecking(true);
    setMessage('');
    try {
      const backup = await withBackupOperation(() => inspectZipBackupFile(uri, password, check));
      if (!mounted.current) { deleteCloudDownload(uri); return; }
      setPasswordPrompt(null);
      if (check) {
        setMessage('已检查清单和媒体文件，共 ' + backup.entries.length + ' 条记录、' + backup.followUps.length +
          ' 条后续、' + (backup.sleepRecords?.length ?? 0) + ' 晚睡眠、' + (backup.drafts?.length ?? 0) + ' 份草稿。');
      } else {
        zipPassword.current = password;
        setPendingZipUri(uri);
        setPendingBackup(backup);
      }
    } catch (error) {
      if (!mounted.current) { deleteCloudDownload(uri); return; }
      if (error instanceof Error && error.message === 'backup-password-required') {
        setPasswordPrompt({ uri, check });
      } else if (password !== undefined) {
        throw error;
      } else {
        deleteCloudDownload(uri);
        setMessage(backupIssue(error) ?? '读取 ZIP 失败，请检查文件是否完整和手机可用空间。');
      }
    } finally {
      opening.current = false;
      setChecking(false);
    }
  }, [deleteCloudDownload]);

  useEffect(() => {
    if (!cloudBackupUri) return;
    const timer = setTimeout(() => void openZip(cloudBackupUri), 0);
    return () => clearTimeout(timer);
  }, [cloudBackupUri, openZip]);

  async function changeOptions(patch: { includeDrafts: boolean } | { password: string | null }) {
    setChecking(true);
    try {
      const next = await updateBackupOptions(db, patch);
      statusRequest.current++;
      setOptions(next);
      if ('password' in patch) setOptionWarning('');
      setPasswordPrompt(null);
      setMessage('includeDrafts' in patch ? next.includeDrafts ? '新备份将包含草稿箱。' : '新备份将不再包含草稿箱。'
        : next.encrypted ? '新 ZIP 已启用密码保护，旧文件保持原样。' : '新 ZIP 将不再加密，旧文件仍需原密码。');
    } finally { setChecking(false); }
  }

  async function toggleDrafts() {
    if (!options || busy) return;
    if (!options.includeDrafts) {
      const answer = await showAppDialog({
        title: '在新备份中包含草稿箱？',
        message: '分享、目录和 WebDAV 备份将包含未发布的草稿及其媒体。编辑旧日记时暂存的文字和未发送的后续仍仅保留在本机。',
        actions: [{ label: '取消', value: 'cancel' }, { label: '包含草稿', value: 'yes', tone: 'primary' }],
      });
      if (answer !== 'yes') return;
    }
    await changeOptions({ includeDrafts: !options.includeDrafts }).catch(() => setMessage('保存备份选项失败'));
  }

  async function configurePassword() {
    if (!options || busy) return;
    if (options.encrypted) {
      const answer = await showAppDialog({
        title: 'ZIP 密码保护',
        message: '更改只影响新建的 ZIP。旧文件仍需原密码，请妥善保存。',
        actions: [{ label: '取消', value: 'cancel' }, { label: '更换密码', value: 'change' }, { label: '关闭保护', value: 'off', tone: 'danger' }],
      });
      if (answer === 'off') {
        const confirm = await showAppDialog({
          title: '关闭密码保护？', message: '此后分享、目录、云备份和新建的完整快照都将使用未加密的 ZIP。',
          actions: [{ label: '取消', value: 'cancel' }, { label: '确认关闭', value: 'yes', tone: 'danger' }],
        });
        if (confirm === 'yes') await changeOptions({ password: null }).catch(() => setMessage('关闭密码保护失败'));
        return;
      }
      if (answer !== 'change') return;
    }
    setPasswordPrompt('setup');
  }

  async function createVerifiedArchive() {
    return withBackupOperation(() => verifiedBackup(db, (completed, total) => {
      setOperationProgress({
        label: total ? '正在读取媒体 ' + completed + '/' + total : '正在整理数据',
        value: 0.08 + 0.74 * (total ? completed / total : 1),
      });
    }));
  }

  async function finishSuccessfulBackup(missingMedia: number) {
    const now = new Date().toISOString();
    await recordVerifiedBackup(db, now, missingMedia);
    if (!missingMedia) setLastExportAt(now);
    await updatePreferences({ lastBackupCheckAt: now, lastBackupSource: '目录备份', lastBackupHealth: missingMedia ? 'warning' : 'healthy' });
  }

  async function exportZip() {
    if (exporting) return;
    setExporting(true);
    setMessage('');
    setOperationProgress({ label: '正在准备记录', value: 0.03 });
    let archive: GeneratedArchive | null = null;
    try {
      archive = await createVerifiedArchive();
      const localDate = new Date().toLocaleDateString('sv-SE');
      setOperationProgress({ label: '正在生成 ZIP 文件', value: 0.88 });
      await exportBackupUri(archive.uri, `拾时备份-${localDate}.zip`);
      const missing = archive.missingMedia ? `，缺少 ${archive.missingMedia} 个媒体文件` : '';
      setMessage(`已生成${archive.encrypted ? '加密' : ''} ZIP（${formatBytes(archive.size)}）${missing}。请确认文件已保存，分享不会顺延备份提醒。`);
    } catch (error) {
      void recordAppError('backup.export-zip', error);
      setMessage(backupIssue(error) ?? '导出失败，请稍后重试');
    } finally {
      deleteGeneratedArchive(archive);
      setExporting(false);
      setOperationProgress(null);
    }
  }

  async function selectBackupDirectory() {
    setMessage('');
    try {
      const result = await chooseBackupDirectory(preferences.backupDirectoryUri);
      if (!result.granted || !result.directoryUri) return;
      await updatePreferences({
        backupDirectoryUri: result.directoryUri,
        backupDirectoryLabel: '系统或网盘目录',
      });
      setMessage('备份目录已设置。拾时只会在此目录中管理自己生成的备份文件。');
      return result.directoryUri;
    } catch (error) {
      void recordAppError('backup.select-directory', error);
      setMessage('无法授权这个目录，请换一个目录再试');
    }
  }

  async function toggleAutomaticBackup() {
    if (preferences.automaticBackupEnabled) {
      await updatePreferences({ automaticBackupEnabled: false });
      setMessage('自动备份已关闭，已有备份文件不会删除。');
      return;
    }
    if (preferences.backupDirectoryUri) {
      await updatePreferences({ automaticBackupEnabled: true });
      setMessage('自动备份已开启，将在应用回到前台时每天检查一次。');
      return;
    }
    try {
      const result = await chooseBackupDirectory();
      if (!result.granted || !result.directoryUri) return;
      await updatePreferences({
        backupDirectoryUri: result.directoryUri,
        backupDirectoryLabel: '系统或网盘目录',
        automaticBackupEnabled: true,
      });
      setMessage('目录已设置，自动备份已开启。');
    } catch (error) {
      void recordAppError('backup.enable-automatic', error);
      setMessage('无法授权这个目录，请换一个目录再试');
    }
  }

  async function changeBackupReminder(days: BackupReminderDays) {
    try {
      const exportedAt = await getLastExportAt(db);
      const enabled = await setBackupReminder(days, exportedAt);
      if (!enabled) {
        await showAppDialog({ title: '没有通知权限', message: '请在手机设置中允许拾时发送通知，才能定期提醒备份。' });
        return;
      }
      await updatePreferences({ backupReminderDays: days });
      setReminderStatus(await syncBackupReminder(days, exportedAt));
    } catch (error) {
      void recordAppError('backup.reminder-setting', error);
      await showAppDialog({ title: '设置失败', message: '暂时无法安排备份提醒，请稍后重试。' });
    }
  }

  async function saveToSelectedDirectory() {
    if (exporting || importing) return;
    setExporting(true);
    setMessage('');
    setOperationProgress({ label: '正在准备记录', value: 0.03 });
    let archive: GeneratedArchive | null = null;
    try {
      const directory = preferences.backupDirectoryUri || await selectBackupDirectory();
      if (!directory) return;
      setMessage('');
      archive = await createVerifiedArchive();
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      setOperationProgress({ label: '正在写入备份目录', value: 0.88 });
      const saved = await saveBackupFileToDirectory(
        directory,
        archive.uri,
        `拾时备份-${stamp}`,
        archive.missingMedia ? Infinity : AUTOMATIC_BACKUP_RETENTION,
      );
      await finishSuccessfulBackup(archive.missingMedia);
      setOperationProgress({ label: '目录备份已完成', value: 1 });
      setMessage(archive.missingMedia
        ? `已写入目录（${formatBytes(saved.size)}），但有 ${archive.missingMedia} 个本地媒体缺失`
        : `${archive.encrypted ? '加密 ZIP ' : 'ZIP '}已写入目录并核对文件大小（${formatBytes(saved.size)}）`);
    } catch (error) {
      void recordAppError('backup.save-directory', error);
      const now = new Date().toISOString();
      await updatePreferences({ lastBackupCheckAt: now, lastBackupSource: '目录备份', lastBackupHealth: 'failed' }).catch(() => undefined);
      setMessage(backupIssue(error) ?? '目录备份失败。请重新选择目录，或检查网盘是否仍可用。');
    } finally {
      deleteGeneratedArchive(archive);
      setExporting(false);
      setOperationProgress(null);
    }
  }

  async function checkBackupHealth() {
    setMessage('');
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/zip', 'application/x-zip-compressed'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled) return;
      await openZip(picked.assets[0].uri, true);
    } catch (error) {
      void recordAppError('backup.health-check', error);
      setMessage('所选 ZIP 检查失败，请确认文件可读取且内容完整');
    }
  }

  async function chooseBackup() {
    setMessage('');
    try {
      const picked = await DocumentPicker.getDocumentAsync({ type: ['application/zip', 'application/x-zip-compressed', 'application/json', 'text/json'], copyToCacheDirectory: true });
      if (picked.canceled) return;
      const asset = picked.assets[0];
      const file = new File(asset.uri);
      const isZip = asset.name.toLowerCase().endsWith('.zip') || asset.mimeType?.includes('zip');
      if (isZip) {
        await openZip(asset.uri);
      } else {
        const backup = parseJournalBackup(await file.text());
        if (draftMediaCount(backup)) { setMessage('这份清单的草稿包含媒体，请选择原始 ZIP 文件。'); return; }
        setPendingBackup(backup);
        setPendingZipUri(null);
      }
    } catch (error) {
      void recordAppError('backup.read-restore-file', error);
      const reason = error instanceof Error ? error.message : '';
      setMessage(reason === 'unsupported-backup' ? '暂不支持这个备份版本' : '无法读取这个备份文件');
    }
  }

  const restoreInProgress = useRef(false);
  async function restoreBackup() {
    if (!pendingBackup || restoreInProgress.current) return;
    restoreInProgress.current = true;
    setImporting(true);
    try {
      await withBackupOperation(() => mergeBackup(pendingBackup));
    } finally {
      restoreInProgress.current = false;
      setImporting(false);
      setOperationProgress(null);
    }
  }

  async function mergeBackup(pendingBackup: JournalBackup) {
    const sleepOnly = isSleepOnlyBackup(pendingBackup);
    setOperationProgress({ label: '正在准备恢复', value: 0.03 });
    let createdImageUris: string[] = [];
    let imported = false;
    let safetySnapshot: Awaited<ReturnType<typeof storeRecoverySnapshotFile>> | null = null;
    let snapshotArchive: GeneratedArchive | null = null;
    let restoreStage: 'snapshot' | 'media' | 'database' | 'preferences' = 'snapshot';
    try {
      if (sleepOnly && pendingBackup.sleepHistoryCorrection) {
        setOperationProgress({ label: '正在保存睡眠记录快照', value: 0.12 });
        const currentData = await createJournalExport(db);
        safetySnapshot = await storeSleepCorrectionSnapshot(currentData);
      } else if (!sleepOnly) {
        setOperationProgress({ label: '正在创建恢复前安全快照', value: 0.04 });
        const policy = await getBackupPolicy(db);
        snapshotArchive = await verifiedBackup(db, (completed, total) => {
          setOperationProgress({ label: total ? `正在备份当前数据 ${completed}/${total}` : '正在备份当前数据', value: 0.04 + 0.28 * (total ? completed / total : 1) });
        }, policy);
        if (snapshotArchive.missingMedia) throw new Error('recovery-snapshot-incomplete');
        safetySnapshot = await storeRecoverySnapshotFile(snapshotArchive.uri, 3, pendingZipUri, policy.password);
      }
      restoreStage = 'media';
      const reportProgress = (completed: number, total: number) => {
        setOperationProgress({
          label: total ? `正在恢复媒体 ${completed}/${total}` : '正在恢复数据',
          value: 0.36 + 0.48 * (total ? completed / total : 1),
        });
      };
      const materialized = pendingZipUri
        ? await materializeZipBackupFile(pendingZipUri, reportProgress, zipPassword.current)
        : await materializeBackupImages(pendingBackup, reportProgress);
      createdImageUris = materialized.createdUris;
      restoreStage = 'database';
      setOperationProgress({ label: '正在合并记录', value: 0.88 });
      const result = await importJournalBackup(db, materialized.backup);
      imported = true;
      // Only remove new copies that lost a merge conflict. The avatar is
      // referenced later, after preferences have been applied.
      if (createdImageUris.length) {
        const referenced = await listReferencedMediaUris(db).then((uris) => new Set(uris)).catch(() => null);
        const avatar = materialized.backup.appPreferences?.avatarLocalUri;
        if (referenced) for (const uri of createdImageUris) {
          if (uri !== avatar && !referenced.has(uri)) deleteJournalImage(uri);
        }
      }
      restoreStage = 'preferences';
      const restoredPreferences = materialized.backup.appPreferences;
      if (restoredPreferences) {
        await updatePreferences({
          nickname: restoredPreferences.nickname,
          signature: restoredPreferences.signature,
          avatarUri: restoredPreferences.avatarLocalUri,
          themeMode: restoredPreferences.themeMode,
          fontSize: restoredPreferences.fontSize,
          readingTheme: restoredPreferences.readingTheme,
          readingFont: restoredPreferences.readingFont,
          readingComfort: restoredPreferences.readingComfort ?? 'comfortable',
          backupReminderDays: restoredPreferences.backupReminderDays,
          locationPrivacyMode: restoredPreferences.locationPrivacyMode ?? 'precise',
          exportLocationMode: restoredPreferences.exportLocationMode ?? 'include',
        });
      }
      clearPendingBackup();
      const nextStats = await getJournalStats(db);
      setStats(nextStats);
      await syncTimeCapsuleNotifications(db).catch(() => undefined);
      const created = result.createdEntries + result.createdFollowUps;
      const updated = result.updatedEntries + result.updatedFollowUps;
      const createdSleep = result.createdSleepRecords ?? 0;
      const updatedSleep = result.updatedSleepRecords ?? 0;
      setOperationProgress({ label: '恢复已完成', value: 1 });
      const draftReport = pendingBackup.drafts?.length
        ? '新增 ' + result.createdDrafts + ' 份草稿，保留本机已有的 ' + result.skippedDrafts + ' 份。' : '';
      setMessage(draftReport + `恢复完成：新增 ${created} 条，更新 ${updated} 条${createdSleep || updatedSleep ? `；睡眠记录新增 ${createdSleep} 晚、更新 ${updatedSleep} 晚` : ''}${restoredPreferences ? '，个人资料和设置已恢复' : ''}。${sleepOnly ? '睡眠记录已合并。' : '恢复前快照已安全保留。'}`);
    } catch (error) {
      void recordAppError(`backup.restore.${restoreStage}`, error);
      if (!imported) createdImageUris.forEach(deleteJournalImage);
      clearPendingBackup();
      const reason = error instanceof Error ? error.message : '';
      setMessage(backupIssue(error) ?? (restoreStage === 'snapshot' || reason.startsWith('recovery-snapshot')
          ? pendingBackup.sleepHistoryCorrection
            ? '无法保存睡眠记录快照，未导入数据。请到“关于拾时”查看诊断信息。'
            : '无法生成恢复前安全快照，未导入数据。请检查手机可用空间后重试。'
          : restoreStage === 'media'
            ? '读取备份文件失败，原有记录没有被清空。请重新选择备份后重试。'
            : imported
              ? '记录已合并，但个人设置没有完整恢复。请到“关于拾时”查看诊断信息。'
              : `合并数据失败，原有记录没有被清空${safetySnapshot ? '，恢复前快照已保留' : ''}。请到“关于拾时”查看诊断信息。`));
    } finally {
      if (safetySnapshot) setSnapshotRevision((value) => value + 1);
      deleteGeneratedArchive(snapshotArchive);
    }
  }

  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="备份与导出" />
    <ScrollView contentContainerStyle={settingsLayout.content} showsVerticalScrollIndicator={false}>
      <View style={[styles.summary, { backgroundColor: readingTheme.surface }]}>
        <Text style={[styles.summaryTitle, { color: readingTheme.accent }]}>备份状态</Text>
        <Text style={[styles.summaryCount, { color: readingTheme.text }]}>{stats.entries} 条记录 · {stats.followUps} 条后续 · {stats.images} 个媒体</Text>
        <Text style={[styles.lastExport, { color: readingTheme.secondary }]}>
          {lastExportAt ? `最近完整备份 · ${formatShortDateTime(lastExportAt)}`
            : legacyExport ? `旧版导出 · ${formatShortDateTime(legacyExport)}（保存状态未知）` : '暂无已确认的完整备份'}
        </Text>
        {preferences.lastBackupSource && <Text style={[styles.lastExport, { color: preferences.lastBackupHealth === 'healthy' ? readingTheme.accent : readingTheme.danger }]}>
          {preferences.lastBackupSource}{preferences.lastBackupHealth === 'healthy' ? '已保存并校验' : preferences.lastBackupHealth === 'warning' ? '有媒体缺失' : '未完成'}
          {preferences.lastBackupCheckAt ? ` · ${formatShortDateTime(preferences.lastBackupCheckAt)}` : ''}
        </Text>}
      </View>
      <SectionTitle>备份选项</SectionTitle>
      <View style={settingsLayout.group}>
        {Platform.OS !== 'web' && <SettingRow title="ZIP 密码保护" disabled={busy || !options} onPress={() => void configurePassword()}
          description={!options ? '未读取' : options.encrypted ? '已开启' : '未开启'} />}
        <SettingRow title="包含草稿箱" checked={Boolean(options?.includeDrafts)} disabled={busy || !options} onPress={() => void toggleDrafts()} />
      </View>
      {optionWarning ? <Text accessibilityLiveRegion="polite" style={[styles.explanationText, { color: readingTheme.danger }]}>{optionWarning}</Text> : null}
      <SectionTitle>手动备份</SectionTitle>
      <View style={settingsLayout.group}>
        {Platform.OS === 'android' && <Pressable disabled={busy} onPress={() => void saveToSelectedDirectory()} style={({ pressed }) => [styles.exportButton, (pressed || exporting) && styles.pressed]}>
          <Text style={styles.exportText}>{preferences.backupDirectoryUri ? '备份到固定目录' : '选择目录并备份'}</Text>
        </Pressable>}
        <Pressable disabled={busy} onPress={() => void exportZip()} style={({ pressed }) => [styles.checkButton, { borderColor: readingTheme.border }, pressed && styles.pressed]}>
          <Text style={[styles.checkText, { color: readingTheme.accent }]}>{Platform.OS === 'web' ? '下载 ZIP' : '分享 ZIP'}</Text>
        </Pressable>
      </View>
      <SectionTitle>自动备份</SectionTitle>
      <View style={settingsLayout.group}>
        {Platform.OS === 'android' && <SettingRow title="每日自动备份" checked={preferences.automaticBackupEnabled}
          description={preferences.lastAutomaticBackupAt ? '最近自动备份 · ' + formatShortDateTime(preferences.lastAutomaticBackupAt) : '打开应用时检查，并自动保留最近 5 份'}
          onPress={() => void toggleAutomaticBackup()} />}
        <SettingChoice title="备份提醒" value={preferences.backupReminderDays}
          options={[[0, '关闭'], [7, '7 天'], [14, '14 天'], [30, '30 天']]} onChange={(days) => void changeBackupReminder(days)} />
        {preferences.backupReminderDays && reminderStatus ? <Text style={[styles.reminderStatus, { color: readingTheme.secondary }]}>
          {reminderStatus.permitted && reminderStatus.nextAt ? '下次提醒 · ' + formatShortDateTime(reminderStatus.nextAt) : '通知未获允许，请在系统设置中开启拾时通知'}
        </Text> : null}
        <SettingRow title="WebDAV 云备份" route="/webdav-backup" description={preferences.lastWebDavBackupAt
          ? '最近成功 · ' + formatShortDateTime(preferences.lastWebDavBackupAt)
          : preferences.webDavServerUrl ? '账号已设置，可以手动上传完整备份' : '连接坚果云、群晖或其他 WebDAV 云盘'} />
      </View>

      <Pressable accessibilityState={{ expanded: advancedVisible }} onPress={() => setAdvancedVisible((value) => !value)} style={[styles.advancedToggle, { borderColor: readingTheme.border }]}>
        <Text style={[styles.advancedToggleText, { color: readingTheme.secondary }]}>更多备份选项</Text>
        <View style={[styles.advancedChevron, { borderColor: readingTheme.secondary }, advancedVisible && styles.advancedChevronOpen]} />
      </Pressable>
      {advancedVisible ? <View style={styles.advancedArea}>
        <View style={[styles.explanation, { backgroundColor: readingTheme.surface }]}>
          <Text style={[styles.explanationTitle, { color: readingTheme.text }]}>完整备份说明</Text>
          <Text style={[styles.explanationText, { color: readingTheme.secondary }]}>ZIP 包含日记、后续、睡眠、时间胶囊、个人资料、设置和本地媒体。草稿箱可选。未发送的后续和旧日记的临时编辑仅留在本机。密码保护不适用于本机数据库、睡眠 JSON 和可阅读导出。</Text>
        </View>
        <SettingRow title="可阅读导出" description="生成 Markdown / HTML，用于阅读或打印" route="/readable-export" />
        {Platform.OS === 'android' && <View style={[styles.directoryCard, { borderColor: readingTheme.border }]}>
          <View style={styles.directoryCopy}>
            <Text style={[styles.explanationTitle, { color: readingTheme.text }]}>固定备份目录</Text>
            <Text style={[styles.explanationText, { color: readingTheme.secondary }]}>
              {preferences.backupDirectoryUri ? `已连接：${preferences.backupDirectoryLabel ?? '系统目录'} · 保留最近 5 份` : '选择手机文件夹或系统文件管理器中的网盘目录'}
            </Text>
          </View>
          <Pressable onPress={() => void selectBackupDirectory()} style={({ pressed }) => [styles.directorySelect, { backgroundColor: readingTheme.surface }, pressed && styles.pressed]}>
            <Text style={[styles.directorySelectText, { color: readingTheme.accent }]}>{preferences.backupDirectoryUri ? '更换' : '选择'}</Text>
          </Pressable>
        </View>}
      </View> : null}

      <SectionTitle>检查与恢复</SectionTitle>
      <SettingRow title="检查手机里的当前数据" description="数据库、媒体文件、回收站与备份状态" route="/data-health" />
      <Pressable disabled={busy} onPress={() => void checkBackupHealth()} style={({ pressed }) => [styles.checkButton, { marginTop: spacing.sm }, { borderColor: readingTheme.border }, pressed && styles.pressed]}><Text style={[styles.checkText, { color: readingTheme.secondary }]}>检查一个 ZIP 备份</Text></Pressable>
      {Platform.OS !== 'web' && <SnapshotList revision={snapshotRevision} disabled={busy || Boolean(pendingBackup)} onOpenZip={openZip}
        onRestore={(backup, uri) => { setPendingBackup(backup); setPendingZipUri(uri); }} />}
      <Pressable disabled={busy} onPress={() => void chooseBackup()} style={({ pressed }) => [styles.importButton, { backgroundColor: readingTheme.accentSoft }, pressed && styles.pressed]}><Text style={[styles.importText, { color: readingTheme.accent }]}>从 ZIP 或 JSON 恢复</Text></Pressable>
    </ScrollView>
    {checking && !passwordPrompt && <ActivityIndicator style={{ padding: spacing.md }} color={readingTheme.accent} />}
    {passwordPrompt && <BackupPassword setup={passwordPrompt === 'setup'}
      onClose={() => {
        if (passwordPrompt !== 'setup') deleteCloudDownload(passwordPrompt.uri);
        setPasswordPrompt(null);
      }}
      onSubmit={(password) => passwordPrompt === 'setup' ? changeOptions({ password }) : openZip(passwordPrompt.uri, passwordPrompt.check, password)} />}
    {operationProgress && !importing ? <View style={[styles.progressArea, { padding: spacing.md }]}>
        <View style={[styles.progressTrack, { backgroundColor: readingTheme.surface }]}><View style={[styles.progressFill, { width: `${Math.round(operationProgress.value * 100)}%` }]} /></View>
        <Text style={[styles.progressLabel, { color: readingTheme.secondary }]}>{operationProgress.label}</Text>
    </View> : null}
    {message ? <Pressable accessibilityRole="button" accessibilityLabel={message + '，点按关闭'} onPress={() => setMessage('')} style={{ backgroundColor: readingTheme.surface, padding: spacing.md }}>
      <Text accessibilityLiveRegion="polite" style={{ textAlign: 'center', fontSize: 12, color: message.includes('失败') ? readingTheme.danger : readingTheme.text }}>{message}　×</Text>
    </Pressable> : null}
    <Modal visible={Boolean(pendingBackup)} transparent animationType="fade" onRequestClose={dismissPendingBackup}>
      <Pressable onPress={dismissPendingBackup} style={styles.overlay}>
        <Pressable onPress={(event) => event.stopPropagation()} style={[styles.confirmCard, { backgroundColor: readingTheme.background }]}>
          <Text style={[styles.confirmTitle, { color: readingTheme.text }]}>合并这份备份？</Text>
          <ScrollView style={{ flexShrink: 1 }}>
            {pendingBackup ? <>
              <Text style={[styles.confirmSummary, { color: readingTheme.accent }]}>{pendingBackup.entries.length} 条记录 · {pendingBackup.followUps.length} 条后续 · {pendingBackup.images.length + (pendingBackup.followUpImages?.length ?? 0) + (pendingBackup.timeCapsuleImages?.length ?? 0) + draftMediaCount(pendingBackup)} 个媒体{pendingBackup.drafts ? ' · ' + pendingBackup.drafts.length + ' 份草稿' : ''}{pendingBackup.sleepRecords?.length ? ` · ${pendingBackup.sleepRecords.length} 晚睡眠` : ''}</Text>
              <View style={[styles.preview, { backgroundColor: readingTheme.surface }]}>
                <View style={styles.previewRow}><Text style={[styles.previewLabel, { color: readingTheme.secondary }]}>备份时间</Text><Text style={[styles.previewValue, { color: readingTheme.text }]}>{formatShortDateTime(pendingBackup.exportedAt)}</Text></View>
                <View style={styles.previewRow}><Text style={[styles.previewLabel, { color: readingTheme.secondary }]}>备份版本</Text><Text style={[styles.previewValue, { color: readingTheme.text }]}>v{pendingBackup.version}</Text></View>
                <View style={styles.previewRow}><Text style={[styles.previewLabel, { color: readingTheme.secondary }]}>地点目录</Text><Text style={[styles.previewValue, { color: readingTheme.text }]}>{pendingBackup.metadataCatalog?.locations.length ?? 0} 个地点</Text></View>
                <View style={styles.previewRow}><Text style={[styles.previewLabel, { color: readingTheme.secondary }]}>个人资料</Text><Text style={[styles.previewValue, { color: readingTheme.text }]}>{pendingBackup.appPreferences ? `${pendingBackup.appPreferences.nickname}${pendingBackup.appPreferences.avatarLocalUri ? ' · 含头像' : ''}` : '旧版备份未包含'}</Text></View>
                <View style={styles.previewRow}><Text style={[styles.previewLabel, { color: readingTheme.secondary }]}>显示与偏好设置</Text><Text style={[styles.previewValue, { color: readingTheme.text }]}>{pendingBackup.appPreferences ? '将一并恢复' : '保留本机设置'}</Text></View>
              </View>
            </> : null}
            <Text style={[styles.confirmHint, { color: readingTheme.secondary }]}>{pendingBackup?.sleepHistoryCorrection ? '将校正旧文档导入的睡眠日期；保留在应用里手动修改或补记的记录。恢复前会保存睡眠记录快照。' : pendingBackup && isSleepOnlyBackup(pendingBackup) ? '仅合并睡眠记录，不改动日记和个人设置。' : '同一日记保留较新的版本。已有草稿、应用锁和 ZIP 密码设置保持不变。'}</Text>
          </ScrollView>
          {importing && operationProgress && <Text accessibilityLiveRegion="polite" style={[styles.progressLabel, { color: readingTheme.accent }]}>{operationProgress.label}</Text>}
          <View style={styles.confirmActions}><Pressable disabled={importing} onPress={dismissPendingBackup} style={[styles.confirmButton, { backgroundColor: readingTheme.surface }]}><Text style={[styles.cancelText, { color: readingTheme.secondary }]}>取消</Text></Pressable><Pressable disabled={importing} onPress={() => void restoreBackup()} style={[styles.confirmButton, styles.restoreButton]}>{importing ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.restoreText}>开始恢复</Text>}</Pressable></View>
        </Pressable>
      </Pressable>
    </Modal>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  summary: { padding: spacing.lg, borderRadius: radii.lg, backgroundColor: colors.primarySoft },
  summaryTitle: { color: colors.primary, fontFamily: fonts.serif, fontSize: 17, fontWeight: '600' }, summaryCount: { marginTop: spacing.sm, color: colors.text, fontSize: 12 }, lastExport: { marginTop: spacing.xs, color: colors.textSecondary, fontSize: 11 },
  explanation: { marginTop: spacing.lg, padding: spacing.lg, borderRadius: radii.lg, backgroundColor: colors.surfaceMuted },
  advancedToggle: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, marginTop: spacing.md, borderTopWidth: StyleSheet.hairlineWidth },
  advancedToggleText: { fontSize: 11, fontWeight: '600' },
  advancedChevron: { width: 7, height: 7, marginTop: -3, borderRightWidth: 1.5, borderBottomWidth: 1.5, borderColor: colors.primary, transform: [{ rotate: '45deg' }] },
  advancedChevronOpen: { marginTop: 4, transform: [{ rotate: '-135deg' }] },
  advancedArea: { paddingBottom: spacing.sm },
  explanationTitle: { color: colors.text, fontSize: 13, fontWeight: '600' }, explanationText: { marginTop: spacing.sm, color: colors.textSecondary, fontSize: 11, lineHeight: 18 },
  directoryCard: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.md, padding: spacing.md, borderWidth: StyleSheet.hairlineWidth, borderRadius: radii.lg },
  directoryCopy: { flex: 1 },
  directorySelect: { minWidth: 58, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill },
  directorySelectText: { color: colors.primary, fontSize: 11, fontWeight: '700' },
  reminderStatus: { marginTop: spacing.xs, marginHorizontal: spacing.xs, fontSize: 11 },
  exportButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill, backgroundColor: colors.primary }, pressed: { opacity: 0.62 }, exportText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  importButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.primarySoft }, importText: { color: colors.primary, fontSize: 12, fontWeight: '700' },
  checkButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: radii.pill },
  checkText: { fontSize: 11, fontWeight: '600' },
  progressArea: { marginTop: spacing.md }, progressTrack: { height: 5, overflow: 'hidden', borderRadius: radii.pill, backgroundColor: colors.surfaceMuted }, progressFill: { height: '100%', borderRadius: radii.pill, backgroundColor: colors.primary }, progressLabel: { marginTop: spacing.xs, color: colors.textSecondary, fontSize: 11, textAlign: 'center' },
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, backgroundColor: colors.overlay }, confirmCard: { width: '100%', maxWidth: 320, maxHeight: '96%', padding: spacing.xl, borderRadius: radii.lg, backgroundColor: colors.background },
  confirmTitle: { color: colors.text, fontFamily: fonts.serif, fontSize: 18, fontWeight: '600', textAlign: 'center' }, confirmSummary: { marginTop: spacing.md, color: colors.primary, fontSize: 12, fontWeight: '600', textAlign: 'center' }, confirmHint: { marginTop: spacing.sm, color: colors.textFaint, fontSize: 11, lineHeight: 17, textAlign: 'center' },
  preview: { gap: spacing.sm, marginTop: spacing.lg, padding: spacing.md, borderRadius: radii.md },
  previewRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md },
  previewLabel: { flexShrink: 0, fontSize: 11, lineHeight: 18 },
  previewValue: { flex: 1, fontSize: 11, fontWeight: '600', lineHeight: 18, textAlign: 'right' },
  confirmActions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.xl }, confirmButton: { flex: 1, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: radii.md, backgroundColor: colors.surfaceMuted }, restoreButton: { backgroundColor: colors.primary }, cancelText: { color: colors.textSecondary, fontSize: 12, fontWeight: '600' }, restoreText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
});
