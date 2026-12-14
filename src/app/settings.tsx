import { SectionTitle, settingsLayout, SettingChoice, SettingRow } from '@/components/ui/settings';
import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import * as LocalAuthentication from 'expo-local-authentication';
import { SafeAreaView } from 'react-native-safe-area-context';
import { showAppDialog } from '@/components/app-dialog-host';
import { useProfileEditor } from '@/components/profile-editor';
import { useFocusEffect, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';

import { getJournalStats, getLastExportAt } from '@/database/journal-repository';
import type { JournalStats } from '@/domain/journal';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { useAppPreferences } from '@/preferences/app-preferences';

const EMPTY_STATS: JournalStats = { entries: 0, followUps: 0, images: 0, deleted: 0 };

export default function SettingsScreen() {
  const db = useSQLiteContext();
  const [stats, setStats] = useState(EMPTY_STATS);
  const [lastExportAt, setLastExportAt] = useState<string | null>(null);
  const { preferences, readingTheme, updatePreferences } = useAppPreferences();
  const { editProfile, profileEditorModal } = useProfileEditor();

  useFocusEffect(useCallback(() => {
    void Promise.all([getJournalStats(db), getLastExportAt(db)]).then(([nextStats, nextExportAt]) => {
      setStats(nextStats);
      setLastExportAt(nextExportAt);
    });
  }, [db]));

  async function toggleAppLock() {
    if (preferences.appLockEnabled) {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: '关闭应用锁',
        fallbackLabel: '使用锁屏密码',
        disableDeviceFallback: false,
      });
      if (result.success) await updatePreferences({ appLockEnabled: false });
      return;
    }
    const [hardware, enrolled] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
    ]);
    if (!hardware || !enrolled) {
      await showAppDialog({ title: '暂时无法开启', message: '请先在手机设置中录入指纹或人脸，并设置锁屏密码。' });
      return;
    }
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: '开启拾时应用锁',
      fallbackLabel: '使用锁屏密码',
      disableDeviceFallback: false,
    });
    if (result.success) await updatePreferences({ appLockEnabled: true });
  }

  const backupLabel = backupStatusLabel(lastExportAt, preferences.lastBackupSource, preferences.lastBackupHealth, stats.entries);
  const backupWarning = preferences.lastBackupHealth === 'failed' || preferences.lastBackupHealth === 'warning'
    || (!lastExportAt && stats.entries >= 20);

  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="我的" />
    <ScrollView contentContainerStyle={settingsLayout.content} showsVerticalScrollIndicator={false}>
      <View style={styles.profile}><Pressable accessibilityLabel="修改头像" onPress={() => editProfile('avatar')}>{preferences.avatarUri ? <Image source={preferences.avatarUri} contentFit="cover" style={[styles.avatar, styles.avatarImage]} /> : <View style={styles.avatar}><Text style={styles.avatarText}>{preferences.nickname.slice(0, 1)}</Text></View>}</Pressable>
        <View style={styles.profileInfo}>
          <Pressable accessibilityLabel="编辑昵称" style={styles.profileField} onPress={() => editProfile('nickname')}><Text numberOfLines={1} style={[styles.brand, { color: readingTheme.text }]}>{preferences.nickname}</Text></Pressable>
          <Pressable accessibilityLabel="编辑个性签名" style={styles.profileField} onPress={() => editProfile('signature')}><Text numberOfLines={1} style={[styles.slogan, { color: readingTheme.secondary }]}>{preferences.signature || '把日子慢慢收好。'}</Text></Pressable>
        </View>
      </View>

      <SectionTitle>使用概览</SectionTitle>
      <View style={[styles.statsCard, { backgroundColor: readingTheme.surface }]}>
        <Stat value={stats.entries} label="记录" />
        <View style={[styles.statDivider, { backgroundColor: readingTheme.border }]} />
        <Stat value={stats.followUps} label="后续" />
        <View style={[styles.statDivider, { backgroundColor: readingTheme.border }]} />
        <Stat value={stats.images} label="媒体" />
      </View>

      <SectionTitle>备份与数据</SectionTitle>
      <View style={settingsLayout.group}>
        <SettingRow title="备份与导出" route="/backup" description={backupLabel} warning={backupWarning}
          trailing={backupWarning ? <View style={[styles.warningDot, { backgroundColor: readingTheme.danger }]} />
            : preferences.lastBackupHealth === 'healthy' ? <Text style={[styles.healthy, { color: readingTheme.accent }]}>✓</Text> : null} />
        <SettingRow title="数据体检" route="/data-health" />
        <SettingRow title="存储空间" route="/storage" description="查看原始媒体与缩略图占用，安全清理缓存" />
        <SettingRow title="回收站" route="/trash" description="移入回收站的记录保留 30 天"
          trailing={stats.deleted > 0 ? <View style={[styles.badge, { backgroundColor: readingTheme.accentSoft }]}>
            <Text style={[styles.badgeText, { color: readingTheme.accent }]}>{stats.deleted}</Text>
          </View> : null} />
      </View>
      <SectionTitle>个性化</SectionTitle>
      <SettingRow title="外观与阅读" route={'/appearance' as Href} description="主题、字体、排版与图片质量" />
      <SectionTitle>隐私与安全</SectionTitle>
      <View style={settingsLayout.group}>
        <SettingRow title="应用锁" description="离开应用后使用手机凭据重新解锁"
          checked={preferences.appLockEnabled} onPress={() => void toggleAppLock()} />
        {preferences.appLockEnabled && <SettingChoice title="再次锁定" value={preferences.appLockDelaySeconds}
          options={[[0, '立即'], [60, '1 分钟'], [300, '5 分钟']]}
          onChange={(appLockDelaySeconds) => void updatePreferences({ appLockDelaySeconds })} />}
        <SettingRow title="地点隐私与体检" route="/location-health" />
      </View>
      <SectionTitle>关于</SectionTitle>
      <SettingRow title="关于拾时" route="/about" description="版本、数据库状态与故障诊断" />
    </ScrollView>
    {profileEditorModal}
  </SafeAreaView>;
}

function Stat({ value, label }: { value: number; label: string }) {
  const { readingTheme } = useAppPreferences();
  return <View style={styles.stat}><Text style={[styles.statValue, { color: readingTheme.text }]}>{value}</Text><Text style={[styles.statLabel, { color: readingTheme.secondary }]}>{label}</Text></View>;
}

function backupStatusLabel(manualAt: string | null, source: string | null, health: 'healthy' | 'warning' | 'failed' | null, entryCount: number) {
  if (health === 'failed') return (source ?? '最近备份') + '未完成，点击检查';
  const latest = manualAt;
  if (health === 'warning') return '最近备份有媒体缺失，点击检查';
  if (!latest) return entryCount >= 20 ? '暂无已确认的完整备份' : '导出 ZIP，并检查备份是否完整可恢复';
  const days = Math.max(0, Math.floor((Date.now() - new Date(latest).getTime()) / 86_400_000));
  return `最近备份：${days ? `${days} 天前` : '今天'}${health === 'healthy' ? ' · 状态正常' : ''}`;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  profile: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  profileInfo: { flex: 1, minWidth: 0, gap: 4 },
  profileField: { minHeight: 24, justifyContent: 'center' },
  avatar: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24, backgroundColor: colors.primary },
  avatarImage: { backgroundColor: 'transparent' },
  avatarText: { color: '#FFFFFF', fontFamily: fonts.serif, fontSize: 18, fontWeight: '600' },
  brand: { color: colors.text, fontFamily: fonts.serif, fontSize: 16, lineHeight: 21, fontWeight: '600' }, slogan: { color: colors.textSecondary, fontSize: 12, lineHeight: 16 },
  statsCard: { minHeight: 64, flexDirection: 'row', alignItems: 'center', borderRadius: radii.md, backgroundColor: colors.surfaceMuted },
  stat: { flex: 1, alignItems: 'center', justifyContent: 'center' }, statValue: { color: colors.text, fontFamily: fonts.serif, fontSize: 16, lineHeight: 21, fontWeight: '600', includeFontPadding: false }, statLabel: { marginTop: 1, color: colors.textSecondary, fontSize: 11 },
  statDivider: { width: StyleSheet.hairlineWidth, height: 24, backgroundColor: colors.border }, badge: { minWidth: 24, height: 24, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, borderRadius: 12, backgroundColor: colors.primarySoft }, badgeText: { color: colors.primary, fontSize: 11, fontWeight: '700' },
  healthy: { color: colors.primary, fontSize: 14, fontWeight: '700' }, warningDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.danger },
});
