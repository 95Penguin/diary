import { SectionTitle, settingsLayout, SettingChoice, SettingRow } from '@/components/ui/settings';
import { PageHeader } from '@/components/ui/page-header';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { File } from 'expo-file-system';

import { recordVerifiedBackup } from '@/database/journal-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, radii, spacing } from '@/theme/tokens';
import { backupIssue } from '@/utils/backup-options';
import { verifiedBackup } from '@/utils/verified-backup';
import { withBackupOperation } from '@/utils/backup-operation';
import { formatShortDateTime } from '@/utils/date';
import { recordAppError } from '@/utils/app-error-log';
import { AppDialog } from '@/components/app-dialog';
import { clearWebDavPassword, getWebDavPassword, saveWebDavPassword } from '@/utils/webdav-credentials';
import { deleteWebDavBackup, downloadWebDavBackup, listWebDavBackups, testWebDavConnection, uploadWebDavBackup, type WebDavBackupFile, type WebDavConfig } from '@/utils/webdav';

function errorMessage(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  if (code === 'webdav-invalid-url') return '服务器地址格式不正确';
  if (code === 'webdav-https-required') return '为保护账号，只支持 HTTPS 地址';
  if (code === 'webdav-credentials-required') return '请填写账号和应用密码';
  if (code === 'webdav-auth-failed') return '账号或应用密码不正确';
  if (code === 'webdav-forbidden') return '当前账号没有访问或写入权限';
  if (code === 'webdav-storage-full') return '云盘空间不足';
  if (code.startsWith('webdav-upload-failed') || code === 'webdav-network-error') return '上传连接中断，已自动重试；请保持应用在前台并检查网络';
  if (code === 'webdav-download-failed') return '云端备份下载失败，请检查网络后重试';
  if (code === 'webdav-size-mismatch') return '上传后的文件大小不一致，已停止本次备份';
  if (code === 'webdav-invalid-manifest' || code === 'webdav-segment-mismatch') return '云端分卷不完整或已损坏，无法恢复';
  if (code.startsWith('webdav-http-')) return `服务器返回异常状态（${code.slice(12)}）`;
  return '操作失败，请稍后重试';
}

function formatBytes(bytes: number) {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function WebDavBackupScreen() {
  const db = useSQLiteContext();
  const { preferences, readingTheme, updatePreferences } = useAppPreferences();
  const [serverUrl, setServerUrl] = useState(preferences.webDavServerUrl);
  const [username, setUsername] = useState(preferences.webDavUsername);
  const [directory, setDirectory] = useState(preferences.webDavDirectory || '拾时备份');
  const [password, setPassword] = useState('');
  const [passwordLoaded, setPasswordLoaded] = useState(false);
  const [working, setWorking] = useState<'test' | 'upload' | null>(null);
  const [message, setMessage] = useState('');
  const [cloudFiles, setCloudFiles] = useState<WebDavBackupFile[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<WebDavBackupFile | null>(null);

  useEffect(() => {
    let active = true;
    void getWebDavPassword()
      .then((value) => { if (active) setPassword(value); })
      .catch((error) => {
        void recordAppError('webdav.read-credentials', error);
        if (active) setMessage('无法读取系统中保存的 WebDAV 密码，请重新填写');
      })
      .finally(() => { if (active) setPasswordLoaded(true); });
    return () => { active = false; };
  }, []);

  function config(): WebDavConfig {
    return { serverUrl, username, password, directory };
  }

  async function refreshList(silent = false) {
    if (!password) return;
    if (!silent) setListLoading(true);
    try { setCloudFiles(await listWebDavBackups(config())); }
    catch (error) { if (!silent) setMessage(errorMessage(error)); }
    finally { if (!silent) setListLoading(false); }
  }

  async function persistConfig(lastWebDavBackupAt = preferences.lastWebDavBackupAt) {
    await Promise.all([
      updatePreferences({
        webDavServerUrl: serverUrl.trim(),
        webDavUsername: username.trim(),
        webDavDirectory: directory.trim() || '拾时备份',
        lastWebDavBackupAt,
      }),
      saveWebDavPassword(password),
    ]);
  }

  async function testConnection() {
    if (working) return;
    setWorking('test'); setMessage('');
    try {
      await testWebDavConnection(config());
      await persistConfig();
      setMessage('连接成功，云端备份目录已经可以使用');
      await refreshList(true);
    } catch (error) {
      void recordAppError('webdav.connection-test', new Error(error instanceof Error ? error.message : 'webdav-unknown'));
      setMessage(errorMessage(error));
    } finally { setWorking(null); }
  }

  async function uploadBackup() {
    if (working) return;
    setWorking('upload'); setMessage('正在整理并验证完整备份…');
    try {
      await persistConfig();
      const completed = await withBackupOperation(async () => {
        const archive = await verifiedBackup(db);
        try {
          setMessage(archive.encrypted ? '已验证加密 ZIP，正在上传到云盘…' : '备份已验证，正在上传到云盘…');
          const now = new Date().toISOString();
          const stamp = `${now.replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}-${now.slice(20, 23)}`;
          let displayedProgress = -1;
          const result = await uploadWebDavBackup(config(), archive.uri, `拾时云备份-${stamp}.zip`, (sent, total) => {
            const percent = Math.min(99, Math.floor((sent / Math.max(total, 1)) * 100));
            if (percent >= displayedProgress + 5) {
              displayedProgress = percent;
              setMessage(`正在上传到云盘… ${percent}%`);
            }
          });
          if (!archive.missingMedia && preferences.webDavBackupRetention) {
            try {
              const files = await listWebDavBackups(config());
              for (const file of files.slice(preferences.webDavBackupRetention)) await deleteWebDavBackup(config(), file.filename, file.segmented);
            } catch (error) { void recordAppError('webdav.retention-cleanup', new Error(error instanceof Error ? error.message : 'webdav-unknown')); }
          }
          return { archive, now, result };
        } finally {
          if (archive.uri.startsWith('file://')) {
            try { const file = new File(archive.uri); if (file.exists) file.delete(); } catch { /* Cache cleanup is best-effort. */ }
          }
        }
      });
      await recordVerifiedBackup(db, completed.now, completed.archive.missingMedia);
      await updatePreferences({ lastWebDavBackupAt: completed.now, lastBackupCheckAt: completed.now, lastBackupSource: '云备份', lastBackupHealth: completed.archive.missingMedia ? 'warning' : 'healthy' });
      setMessage(completed.archive.missingMedia
        ? `已上传 ${formatBytes(completed.result.size)}，但有 ${completed.archive.missingMedia} 个本地媒体文件缺失`
        : `云备份完成${completed.archive.encrypted ? '（已加密）' : ''}：${completed.result.filename}（${formatBytes(completed.result.size)}）`);
      await refreshList(true);
    } catch (error) {
      await updatePreferences({ lastBackupCheckAt: new Date().toISOString(), lastBackupSource: '云备份', lastBackupHealth: 'failed' }).catch(() => undefined);
      void recordAppError('webdav.upload', new Error(error instanceof Error ? error.message : 'webdav-unknown'));
      setMessage(backupIssue(error) ?? errorMessage(error));
    } finally { setWorking(null); }
  }

  async function restoreCloudBackup(file: WebDavBackupFile) {
    if (working) return;
    setWorking('upload'); setMessage('正在下载并验证云端备份…');
    let downloadedUri: string | null = null;
    try {
      const downloaded = await downloadWebDavBackup(config(), file.filename, file.segmented);
      downloadedUri = downloaded.uri;
      router.push({ pathname: '/backup', params: { cloudBackupUri: downloaded.uri } });
      downloadedUri = null;
    } catch (error) {
      if (downloadedUri?.startsWith('file://')) {
        try { const downloaded = new File(downloadedUri); if (downloaded.exists) downloaded.delete(); } catch { /* Cache cleanup is best-effort. */ }
      }
      void recordAppError('webdav.download', new Error(error instanceof Error ? error.message : 'webdav-unknown'));
      setMessage(errorMessage(error));
    } finally { setWorking(null); }
  }

  async function removeCloudBackup() {
    if (!pendingDelete || working) return;
    const target = pendingDelete;
    setPendingDelete(null); setWorking('upload');
    try {
      await deleteWebDavBackup(config(), target.filename, target.segmented);
      setCloudFiles((items) => items.filter((item) => item.filename !== target.filename));
      setMessage('云端备份已删除');
    } catch (error) { setMessage(errorMessage(error)); }
    finally { setWorking(null); }
  }

  async function clearSettings() {
    if (working) return;
    try {
      await clearWebDavPassword();
      await updatePreferences({ webDavServerUrl: '', webDavUsername: '', webDavDirectory: '拾时备份', lastWebDavBackupAt: null, automaticWebDavBackupEnabled: false });
      setServerUrl(''); setUsername(''); setPassword(''); setDirectory('拾时备份');
      setMessage('WebDAV 账号设置已从本机清除，云端文件不会删除');
    } catch (error) {
      void recordAppError('webdav.clear-settings', error);
      setMessage('清除设置失败，请稍后重试');
    }
  }

  async function toggleAutomaticBackup() {
    if (!preferences.automaticWebDavBackupEnabled && (!serverUrl.trim() || !username.trim() || !password)) {
      setMessage('请先填写账号、应用密码并测试连接');
      return;
    }
    try {
      await persistConfig();
      await updatePreferences({ automaticWebDavBackupEnabled: !preferences.automaticWebDavBackupEnabled });
      setMessage(preferences.automaticWebDavBackupEnabled ? '自动云备份已关闭' : '自动云备份已开启，将在打开应用时按频率检查');
    } catch (error) {
      void recordAppError('webdav.toggle-automatic', error);
      setMessage('自动备份设置保存失败，请稍后重试');
    }
  }

  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]} edges={['top', 'bottom']}>
    <PageHeader title="WebDAV 云备份" />
    <ScrollView contentContainerStyle={settingsLayout.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <SectionTitle first>云盘账号</SectionTitle>
      <View style={[styles.form, { backgroundColor: readingTheme.surface }]}>
        <Text style={[styles.label, { color: readingTheme.secondary }]}>WebDAV 服务器</Text><TextInput autoCapitalize="none" autoCorrect={false} keyboardType="url" value={serverUrl} onChangeText={setServerUrl} placeholder="https://dav.example.com/dav/" placeholderTextColor={readingTheme.secondary} style={[styles.input, { color: readingTheme.text, borderColor: readingTheme.border }]} />
        <Text style={[styles.label, { color: readingTheme.secondary }]}>账号</Text><TextInput autoCapitalize="none" autoCorrect={false} value={username} onChangeText={setUsername} placeholder="WebDAV 账号" placeholderTextColor={readingTheme.secondary} style={[styles.input, { color: readingTheme.text, borderColor: readingTheme.border }]} />
        <Text style={[styles.label, { color: readingTheme.secondary }]}>应用密码</Text><TextInput editable={passwordLoaded} autoCapitalize="none" autoCorrect={false} secureTextEntry value={password} onChangeText={setPassword} placeholder={passwordLoaded ? 'WebDAV 应用密码' : '正在读取…'} placeholderTextColor={readingTheme.secondary} style={[styles.input, { color: readingTheme.text, borderColor: readingTheme.border }]} />
        <Text style={[styles.label, { color: readingTheme.secondary }]}>云端目录</Text><TextInput autoCapitalize="none" autoCorrect={false} value={directory} onChangeText={setDirectory} placeholder="拾时备份" placeholderTextColor={readingTheme.secondary} style={[styles.input, { color: readingTheme.text, borderColor: readingTheme.border }]} />
        <Text style={[styles.securityHint, { color: readingTheme.secondary }]}>网盘密码保存在系统安全存储中。ZIP 密码和草稿选项在「备份与导出」中单独设置。</Text>
      </View>
      <Pressable disabled={Boolean(working) || !passwordLoaded} onPress={() => void testConnection()} style={({ pressed }) => [styles.secondaryButton, { borderColor: readingTheme.border }, (pressed || working) && styles.pressed]}>{working === 'test' ? <ActivityIndicator color={readingTheme.accent} /> : <Text style={[styles.secondaryText, { color: readingTheme.accent }]}>保存并测试连接</Text>}</Pressable>
      <Pressable disabled={Boolean(working) || !passwordLoaded} onPress={() => void uploadBackup()} style={({ pressed }) => [styles.primaryButton, (pressed || working) && styles.pressed]}>{working === 'upload' ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.primaryText}>立即备份到云端</Text>}</Pressable>
      {preferences.lastWebDavBackupAt ? <Text style={[styles.lastBackup, { color: readingTheme.secondary }]}>最近上传：{formatShortDateTime(preferences.lastWebDavBackupAt)}</Text> : null}
      {message ? <Text style={[styles.message, { color: message.includes('失败') || message.includes('不正确') || message.includes('不足') ? readingTheme.danger : readingTheme.accent }]}>{message}</Text> : null}
      <SectionTitle>自动备份</SectionTitle>
      <View style={settingsLayout.group}>
        <SettingRow title="自动云备份" description="打开应用或回到前台时检查，不会自动恢复"
          checked={preferences.automaticWebDavBackupEnabled} onPress={() => void toggleAutomaticBackup()} />
        <SettingRow title="仅 Wi‑Fi 上传" description="关闭后可能消耗较多移动流量" checked={preferences.webDavWifiOnly}
          onPress={() => void updatePreferences({ webDavWifiOnly: !preferences.webDavWifiOnly })} />
        <SettingChoice title="备份频率" value={preferences.webDavBackupIntervalDays} options={[[1, '每天'], [3, '3 天'], [7, '7 天']]}
          onChange={(webDavBackupIntervalDays) => void updatePreferences({ webDavBackupIntervalDays })} />
        <SettingChoice title="云端保留" value={preferences.webDavBackupRetention} options={[[5, '5 份'], [10, '10 份'], [20, '20 份'], [0, '不清理']]}
          onChange={(webDavBackupRetention) => void updatePreferences({ webDavBackupRetention })} />
      </View>
      <View style={styles.cloudHeader}><Text accessibilityRole="header" style={[styles.cloudTitle, { color: readingTheme.secondary }]}>云端备份</Text><Pressable disabled={listLoading || Boolean(working)} onPress={() => void refreshList()}><Text style={[styles.refreshText, { color: readingTheme.accent }]}>{listLoading ? '读取中…' : '刷新'}</Text></Pressable></View>
      {cloudFiles.length ? <View style={styles.cloudList}>{cloudFiles.map((file) => <View key={file.filename} style={[styles.cloudRow, { backgroundColor: readingTheme.surface }]}><View style={styles.cloudCopy}><Text numberOfLines={1} style={[styles.cloudName, { color: readingTheme.text }]}>{file.filename}</Text><Text style={[styles.cloudMeta, { color: readingTheme.secondary }]}>{formatBytes(file.size)}{file.segmented ? ' · 分卷备份' : ''}{file.modifiedAt ? ` · ${formatShortDateTime(file.modifiedAt)}` : ''}</Text></View><Pressable disabled={Boolean(working)} onPress={() => void restoreCloudBackup(file)} style={[styles.cloudAction, { backgroundColor: readingTheme.accentSoft }]}><Text style={[styles.cloudActionText, { color: readingTheme.accent }]}>验证恢复</Text></Pressable><Pressable disabled={Boolean(working)} hitSlop={8} onPress={() => setPendingDelete(file)}><Text style={[styles.deleteText, { color: readingTheme.danger }]}>删除</Text></Pressable></View>)}</View> : <Text style={[styles.emptyCloud, { color: readingTheme.secondary }]}>{passwordLoaded && password ? '点击“刷新”查看云端备份' : '设置并测试连接后即可查看'}</Text>}
      <Pressable disabled={Boolean(working)} onPress={() => void clearSettings()} style={styles.clearButton}><Text style={[styles.clearText, { color: readingTheme.secondary }]}>清除本机 WebDAV 设置</Text></Pressable>
    </ScrollView>
    <AppDialog visible={Boolean(pendingDelete)} title="删除这份云端备份？" message={pendingDelete?.filename} onClose={() => setPendingDelete(null)} actions={[{ label: '取消', onPress: () => setPendingDelete(null) }, { label: '删除', tone: 'danger', onPress: () => void removeCloudBackup() }]} />
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 }, form: { padding: spacing.lg, borderRadius: radii.lg }, label: { marginTop: spacing.sm, marginBottom: 5, fontSize: 11 }, input: { minHeight: 44, paddingHorizontal: spacing.md, borderWidth: StyleSheet.hairlineWidth, borderRadius: radii.md, fontSize: 12 }, securityHint: { marginTop: spacing.md, fontSize: 10, lineHeight: 16 },
  secondaryButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: spacing.md, borderWidth: StyleSheet.hairlineWidth, borderRadius: radii.pill }, secondaryText: { color: colors.primary, fontSize: 12, fontWeight: '700' }, primaryButton: { minHeight: 46, alignItems: 'center', justifyContent: 'center', marginTop: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.primary }, primaryText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' }, pressed: { opacity: 0.62 }, lastBackup: { marginTop: spacing.md, fontSize: 11, textAlign: 'center' }, message: { marginTop: spacing.sm, fontSize: 11, lineHeight: 17, textAlign: 'center' }, clearButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: spacing.xl }, clearText: { fontSize: 11 },
  cloudHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.xl, marginBottom: spacing.sm }, cloudTitle: { fontSize: 12, lineHeight: 18, fontWeight: '600' }, refreshText: { color: colors.primary, fontSize: 11, fontWeight: '700' }, cloudList: { gap: spacing.sm }, cloudRow: { minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderRadius: radii.md }, cloudCopy: { flex: 1, minWidth: 0 }, cloudName: { fontSize: 11, fontWeight: '600' }, cloudMeta: { marginTop: 3, fontSize: 10 }, cloudAction: { minHeight: 40, justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.primarySoft }, cloudActionText: { color: colors.primary, fontSize: 11, fontWeight: '700' }, deleteText: { color: colors.danger, fontSize: 11 }, emptyCloud: { paddingVertical: spacing.lg, textAlign: 'center', fontSize: 11 },
});
