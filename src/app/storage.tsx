import { LoadError, PageLoading } from '@/components/empty-state';
import { ButtonLabel, PrimaryButton } from '@/components/ui/buttons';
import { SectionTitle, SettingRow, settingsLayout } from '@/components/ui/settings';
import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { SafeAreaView } from 'react-native-safe-area-context';

import { showAppDialog } from '@/components/app-dialog-host';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { formatFileSize } from '@/utils/media-file-info';
import { clearImageThumbnailCache } from '@/utils/image-thumbnail-cache';
import { getMediaStorageReport } from '@/utils/media-storage-report';

type Report = Awaited<ReturnType<typeof getMediaStorageReport>>;
export default function StorageScreen() {
  const db = useSQLiteContext();
  const { readingTheme } = useAppPreferences();
  const [report, setReport] = useState<Report | null>(null);
  const [clearing, setClearing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);

  useFocusEffect(useCallback(() => {
    void revision;
    let active = true;
    setLoadError(false);
    setReport(null);
    void getMediaStorageReport(db).then(
      (next) => { if (active) setReport(next); },
      () => { if (active) setLoadError(true); },
    );
    return () => { active = false; };
  }, [db, revision]));

  async function clearCache() {
    if (!report?.thumbnailBytes || clearing) return;
    const decision = await showAppDialog({ title: '仅清理缩略图缓存？', message: `将清理约 ${sizeLabel(report.thumbnailBytes)}。原始图片和视频会保留。下次启动时会重新生成预览，缓存会再次占用空间。`, actions: [{ label: '取消', value: 'cancel' }, { label: '清理缓存', value: 'clear', tone: 'primary' }] });
    if (decision !== 'clear') return;
    setClearing(true);
    try {
      await clearImageThumbnailCache(db);
      await getMediaStorageReport(db).then(setReport);
    } catch {
      await showAppDialog({ title: '缓存清理失败', message: '原始图片和视频没有受到影响，请稍后重试。' });
    } finally { setClearing(false); }
  }
  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="存储空间" />
    {loadError ? <LoadError title="存储空间读取失败" onRetry={() => setRevision((value) => value + 1)} />
      : !report ? <PageLoading /> : <ScrollView contentContainerStyle={settingsLayout.content}>
        <Text style={[styles.total, { color: readingTheme.text }]}>{sizeLabel(report.totalBytes)}</Text>
        <Text style={[styles.caption, { color: readingTheme.secondary }]}>已统计 {report.mediaCount} 个媒体 · 含缩略图</Text>
        <View style={[styles.card, { backgroundColor: readingTheme.surface }]}>
          <Row label="原始图片" value={report.imageBytes} />
          <Row label="原始视频" value={report.videoBytes} />
          <Row label="缩略图缓存" value={report.thumbnailBytes} />
        </View>
        {report.databaseBytes != null && <>
          <SectionTitle>其他本机数据</SectionTitle>
          <View style={[styles.card, { backgroundColor: readingTheme.surface }]}>
            <Row label="日记数据库" value={report.databaseBytes} />
            {report.snapshotBytes != null && <Row label="恢复快照" value={report.snapshotBytes} />}
          </View>
          <Text style={[styles.note, { color: readingTheme.secondary }]}>本机数据单独统计，不计入顶部媒体用量。</Text>
        </>}
        {report.missing > 0 && <SettingRow title="查看媒体" route="/media-library" />}
        {report.missing ? <Text style={[styles.notice, { color: readingTheme.danger }]}>发现 {report.missing} 个原文件缺失，可前往媒体详情处理。</Text> : null}
        <PrimaryButton disabled={!report.thumbnailBytes || clearing} onPress={() => void clearCache()} style={styles.button}>
          <ButtonLabel>{clearing ? '正在清理…' : '清理缩略图缓存 · ' + sizeLabel(report.thumbnailBytes)}</ButtonLabel>
        </PrimaryButton>
        <Text style={[styles.note, { color: readingTheme.secondary }]}>清理后，下次启动时会重新生成预览。原图、视频、记录和备份都会保留。</Text>
      </ScrollView>}
  </SafeAreaView>;
}

function sizeLabel(bytes: number) { return bytes ? formatFileSize(bytes) : '0 KB'; }

function Row({ label, value }: { label: string; value: number }) {
  const { readingTheme } = useAppPreferences();
  return <View style={[styles.row, { borderBottomColor: readingTheme.border }]}>
    <Text style={[styles.rowLabel, { color: readingTheme.text }]}>{label}</Text>
    <Text style={[styles.rowValue, { color: readingTheme.secondary }]}>{sizeLabel(value)}</Text>
  </View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  total: { marginTop: spacing.lg, fontFamily: fonts.serif, fontSize: 34, fontWeight: '700' },
  caption: { marginTop: spacing.xs, fontSize: 12 },
  card: { marginTop: spacing.xxl, paddingHorizontal: spacing.lg, borderRadius: radii.md },
  row: { minHeight: 54, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth },
  rowLabel: { fontSize: 13 },
  rowValue: { fontSize: 12 },
  notice: { marginTop: spacing.lg, fontSize: 11, lineHeight: 18 },
  button: { marginTop: spacing.xxl },
  note: { marginTop: spacing.md, fontSize: 11, lineHeight: 17, textAlign: 'center' },
});
