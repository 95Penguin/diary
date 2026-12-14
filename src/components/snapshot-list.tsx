import { Directory, File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { showAppDialog } from '@/components/app-dialog-host';
import type { JournalBackup } from '@/domain/journal';
import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import { exportBackupUri } from '@/utils/backup-export';
import { parseJournalBackup } from '@/utils/backup-import';
import { snapshotKind } from '@/utils/snapshot-retention';

type Snapshot = { file: File; zip: boolean; size: number; time: number };

function sizeLabel(bytes: number) {
  return bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
}

export function SnapshotList({ revision, disabled, onRestore, onOpenZip }: {
  onOpenZip: (uri: string) => Promise<void>;
  revision: number;
  disabled: boolean;
  onRestore: (backup: JournalBackup, zipUri: string | null) => void;
}) {
  const { readingTheme: theme } = useAppPreferences();
  const [items, setItems] = useState<Snapshot[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const reload = useCallback(() => {
    try {
      const directory = new Directory(Paths.document, 'recovery-snapshots');
      const files = directory.exists ? directory.list() : [];
      setItems(files.flatMap((file) => {
        if (!(file instanceof File)) return [];
        const kind = snapshotKind(file.name);
        if (!kind) return [];
        return [{ file, zip: kind === 'zip', size: file.size, time: file.modificationTime ?? 0 }];
      }).sort((a, b) => b.time - a.time));
      setError('');
    } catch { setError('无法读取快照，点按重试'); }
  }, []);
  useEffect(() => {
    const frame = requestAnimationFrame(reload);
    return () => cancelAnimationFrame(frame);
  }, [reload, revision]);

  async function run({ file, zip }: Snapshot, action: 'preview' | 'share' | 'delete') {
    if (disabled || working.current) return;
    working.current = true;
    setBusy(true);
    try {
      if (action === 'preview') {
        if (zip) await onOpenZip(file.uri);
        else onRestore(parseJournalBackup(await file.text()), null);
      } else if (action === 'share') {
        await exportBackupUri(file.uri, file.name, zip ? 'application/zip' : 'application/json');
      } else {
        const answer = await showAppDialog({
          title: '删除这份快照？', message: '删除后无法找回，手机里的当前记录会保留。',
          actions: [{ label: '取消', value: 'cancel' }, { label: '删除', value: 'delete', tone: 'danger' }],
        });
        if (answer === 'delete') { file.delete(); reload(); }
      }
    } catch {
      await showAppDialog({ title: action === 'preview' ? '快照无法读取或校验未通过' : '快照操作失败', message: '当前记录没有改动。' });
    } finally { working.current = false; setBusy(false); }
  }

  const count = items.length;
  return <View style={[styles.card, { backgroundColor: theme.surface }]}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} style={styles.row}
      onPress={() => error ? reload() : setExpanded(!expanded)}>
      <Text style={[styles.title, { color: theme.text }]}>恢复前快照</Text>
      <Text style={{ color: theme.secondary, fontSize: 12 }}>{error || (busy ? '处理中…' : count ? `${count} 份 · ${sizeLabel(items.reduce((sum, item) => sum + item.size, 0))}` : '暂无快照')} {expanded ? '−' : '＋'}</Text>
    </Pressable>
    {expanded && <Text style={[styles.hint, { color: theme.secondary }]}>快照保存在本机，导出保留原文件的加密状态。合并时保留较新的记录，不能整库回退。</Text>}
    {expanded && items.map((item) => <View key={item.file.uri} style={[styles.item, { borderTopColor: theme.border }]}>
      <View style={styles.row}>
        <Text style={{ color: theme.text, fontSize: 13 }}>{item.zip ? '完整 ZIP' : '睡眠记录'} · {sizeLabel(item.size)}</Text>
        <Text style={{ color: theme.secondary, fontSize: 11 }}>{item.time ? new Date(item.time).toLocaleString('zh-CN', { hour12: false }) : ''}</Text>
      </View>
      <View style={styles.row}>
        {([['preview', '预览并合并'], ['share', '导出'], ['delete', '删除']] as const).map(([key, label]) =>
          <Pressable key={key} accessibilityRole="button" disabled={busy || disabled} style={styles.action} onPress={() => void run(item, key)}>
            <Text style={{ color: key === 'delete' ? theme.danger : theme.accent, fontSize: 13 }}>{label}</Text>
          </Pressable>)}
      </View>
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  card: { marginTop: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radii.md },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', minHeight: 44 },
  title: { fontSize: 13, fontWeight: '600' },
  hint: { fontSize: 12, lineHeight: 18, paddingBottom: spacing.md },
  item: { borderTopWidth: StyleSheet.hairlineWidth },
  action: { minHeight: 44, minWidth: 48, justifyContent: 'center', alignItems: 'center' },
});
