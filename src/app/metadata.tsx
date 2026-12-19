import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Modal } from '@/components/ui/modal';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppDialog } from '@/components/app-dialog';
import { CompactPillButton, PrimaryButton } from '@/components/ui/buttons';
import {
  addMetadataItem,
  listLocationDuplicateSuggestions,
  listMetadataUsage,
  removeLocationEverywhere,
  removeTagEverywhere,
  renameLocationEverywhere,
  renameTagEverywhere,
  toggleMetadataPinned,
  type MetadataUsage,
  type MetadataUsageItem,
} from '@/database/journal-repository';
import type { LocationDuplicateSuggestion } from '@/utils/location-duplicates';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, fonts, radii, spacing } from '@/theme/tokens';

type MetadataKind = 'tag' | 'location';
type PendingItem = { kind: MetadataKind; item: MetadataUsageItem };
type PendingEdit = { kind: MetadataKind; item: MetadataUsageItem | null };
const EMPTY_USAGE: MetadataUsage = { tags: [], locations: [] };

export default function MetadataScreen() {
  const db = useSQLiteContext();
  const duplicatesOnly = useLocalSearchParams<{ duplicates?: string }>().duplicates === '1';
  const { readingTheme } = useAppPreferences();
  const [usage, setUsage] = useState(EMPTY_USAGE);
  const [editing, setEditing] = useState<PendingEdit | null>(null);
  const [deleting, setDeleting] = useState<PendingItem | null>(null);
  const [editValue, setEditValue] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<LocationDuplicateSuggestion[]>([]);
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const [duplicatesChecked, setDuplicatesChecked] = useState(false);
  const checking = useRef(false);
  const started = useRef(false);
  const [merging, setMerging] = useState<{ suggestion: LocationDuplicateSuggestion; keep: string } | null>(null);

  const load = useCallback(async () => {
    setUsage(await listMetadataUsage(db));
  }, [db]);

  function beginRename(kind: MetadataKind, item: MetadataUsageItem) {
    setEditValue(item.value);
    setEditing({ kind, item });
  }

  const checkDuplicates = useCallback(async () => {
    if (checking.current) return;
    checking.current = true;
    setCheckingDuplicates(true);
    try {
      setDuplicates(await listLocationDuplicateSuggestions(db));
      setDuplicatesChecked(true);
    } catch {
      setNotice('重复地点暂时无法检查，请稍后重试。');
    } finally {
      checking.current = false;
      setCheckingDuplicates(false);
    }
  }, [db]);

  useFocusEffect(useCallback(() => {
    if (!duplicatesOnly) {
      started.current = false;
      void load();
    } else if (!started.current) {
      // The map shortcut does not need to load or mount the full metadata catalog.
      started.current = true;
      void checkDuplicates();
    }
  }, [duplicatesOnly, load, checkDuplicates]));

  function beginAdd(kind: MetadataKind) {
    setEditValue('');
    setEditing({ kind, item: null });
  }

  async function saveRename() {
    if (!editing || !editValue.trim()) return;
    if (!editing.item) await addMetadataItem(db, editing.kind, editValue);
    else if (editing.kind === 'tag') await renameTagEverywhere(db, editing.item.value, editValue);
    else await renameLocationEverywhere(db, editing.item.value, editValue);
    setEditing(null);
    await load();
  }

  async function togglePinned(kind: MetadataKind, item: MetadataUsageItem) {
    try {
      await toggleMetadataPinned(db, kind, item.value);
      await load();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '暂时无法置顶');
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    if (deleting.kind === 'tag') await removeTagEverywhere(db, deleting.item.value);
    else await removeLocationEverywhere(db, deleting.item.value);
    setDeleting(null);
    await load();
  }

  async function confirmMerge() {
    if (!merging) return;
    const { suggestion, keep } = merging;
    const remove = suggestion.first.name === keep ? suggestion.second.name : suggestion.first.name;
    await renameLocationEverywhere(db, remove, keep);
    setMerging(null);
    setDuplicates([]);
    await Promise.all([checkDuplicates(), duplicatesOnly ? undefined : load()]);
  }

  return <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title={duplicatesOnly ? '重复地点检查' : '标签与地点'} />
    <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
      {!duplicatesOnly && <MetadataSection
        title="标签"
        emptyText="记录时添加的标签会出现在这里"
        items={usage.tags}
        prefix="#"
        maxPinned={4}
        onAdd={() => beginAdd('tag')}
        onRename={(item) => beginRename('tag', item)}
        onTogglePinned={(item) => void togglePinned('tag', item)}
        onDelete={(item) => setDeleting({ kind: 'tag', item })}
      />}
      <View style={styles.duplicateCheckRow}>
        <View style={styles.checkCopy}>
          {!duplicatesOnly && <Text style={[styles.sectionTitle, { color: readingTheme.text }]}>重复地点检查</Text>}
          <Text accessibilityLiveRegion="polite" style={[styles.sectionCount, { color: readingTheme.secondary }]}>
            {checkingDuplicates ? '正在检查地点…' : duplicatesChecked
              ? duplicates.length ? `发现 ${duplicates.length} 组疑似重复地点` : '没有发现疑似重复地点'
              : '需要时再进行本地检测'}
          </Text>
        </View>
        <CompactPillButton disabled={checkingDuplicates} onPress={() => void checkDuplicates()}
          style={[styles.addButton, { backgroundColor: readingTheme.surface }]}>
          {checkingDuplicates ? <ActivityIndicator size="small" color={colors.primary} />
            : <Text style={[styles.addText, { color: readingTheme.accent }]}>{duplicatesChecked ? '重新检查' : '开始检查'}</Text>}
        </CompactPillButton>
      </View>
      {duplicates.length ? <View style={styles.duplicateSection}>
        <Text style={[styles.duplicateHint, { color: readingTheme.secondary }]}>只有确认后才会合并。坐标和记录正文不会删除。</Text>
        {duplicates.map((suggestion) => <View key={JSON.stringify([suggestion.first.name, suggestion.second.name])} style={[styles.duplicateCard, { backgroundColor: readingTheme.surface }]}>
          <View style={styles.duplicateNames}><Text numberOfLines={1} style={[styles.duplicateName, { color: readingTheme.text }]}>{suggestion.first.name} · {suggestion.first.count} 条</Text><Text style={[styles.duplicateSwap, { color: readingTheme.accent }]}>⇄</Text><Text numberOfLines={1} style={[styles.duplicateName, { color: readingTheme.text }]}>{suggestion.second.name} · {suggestion.second.count} 条</Text></View>
          <Text style={[styles.duplicateReason, { color: readingTheme.secondary }]}>{suggestion.reason} · 相距约 {suggestion.distanceMeters < 1000 ? `${suggestion.distanceMeters} 米` : `${(suggestion.distanceMeters / 1000).toFixed(1)} 公里`}</Text>
          <View style={styles.duplicateActions}>
            {[suggestion.first, suggestion.second].map(({ name }) => <Pressable key={name} accessibilityRole="button"
              style={styles.keepButton} disabled={checkingDuplicates} onPress={() => setMerging({ suggestion, keep: name })}>
              <Text style={[styles.mergeAction, { color: readingTheme.accent }]}>保留“{name}”</Text>
            </Pressable>)}
          </View>
        </View>)}
      </View> : null}
      {!duplicatesOnly && <MetadataSection
        title="地点"
        emptyText="使用过的地点会出现在这里；重命名可设置别名或合并同名地点"
        items={usage.locations}
        prefix="⌖ "
        maxPinned={4}
        onAdd={() => beginAdd('location')}
        onRename={(item) => beginRename('location', item)}
        onTogglePinned={(item) => void togglePinned('location', item)}
        onDelete={(item) => setDeleting({ kind: 'location', item })}
      />}
    </ScrollView>

    <Modal visible={Boolean(editing)} transparent animationType="fade" onRequestClose={() => setEditing(null)}>
      <Pressable onPress={() => setEditing(null)} style={styles.overlay}>
        <Pressable onPress={(event) => event.stopPropagation()} style={[styles.editorCard, { backgroundColor: readingTheme.background }]}>
          <Text style={[styles.editorTitle, { color: readingTheme.text }]}>{editing?.item ? editing.kind === 'location' ? '设置地点别名 / 合并' : '重命名标签' : '新增'}{editing?.item ? '' : editing?.kind === 'tag' ? '标签' : '地点'}</Text>
          <TextInput autoFocus maxLength={editing?.kind === 'tag' ? 12 : 100} value={editValue} onChangeText={setEditValue} onSubmitEditing={() => void saveRename()} returnKeyType="done" placeholderTextColor={readingTheme.secondary} style={[styles.input, { backgroundColor: readingTheme.surface, color: readingTheme.text }]} />
          <Text style={[styles.mergeHint, { color: readingTheme.secondary }]}>{editing?.kind === 'location' ? '输入“学校”等别名；如果名称已经存在，会把记录自动合并到该地点。坐标不会被删除。' : '如果名称已经存在，会自动合并。'}</Text>
          <View style={styles.editorActions}>
            <Pressable onPress={() => setEditing(null)} style={styles.editorCancel}><Text style={[styles.cancel, { color: readingTheme.secondary }]}>取消</Text></Pressable>
            <PrimaryButton disabled={!editValue.trim()} onPress={() => void saveRename()} style={styles.editorSave}><Text style={styles.save}>保存</Text></PrimaryButton>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
    <AppDialog
      visible={Boolean(deleting)}
      title={`移除${deleting?.kind === 'tag' ? '标签' : '地点'}？`}
      message={deleting?.kind === 'tag'
        ? `“#${deleting.item.value}”会从 ${deleting.item.count} 条记录中移除，记录正文不会改变。`
        : `“${deleting?.item.value ?? ''}”会从 ${deleting?.item.count ?? 0} 条记录中移除，记录正文不会改变。`}
      onClose={() => setDeleting(null)}
      actions={[
        { label: '取消', onPress: () => setDeleting(null) },
        { label: '移除', tone: 'danger', onPress: confirmDelete },
      ]}
    />
    <AppDialog visible={Boolean(notice)} title="操作未完成" message={notice ?? ''} onClose={() => setNotice(null)} actions={[{ label: '知道了', tone: 'primary', onPress: () => setNotice(null) }]} />
    <AppDialog visible={Boolean(merging)} title="合并这两个地点？" message={merging ? `将把“${merging.suggestion.first.name === merging.keep ? merging.suggestion.second.name : merging.suggestion.first.name}”合并到“${merging.keep}”。所有同名记录（含回收站）和草稿都会改为“${merging.keep}”，正文和坐标不变。` : ''} onClose={() => setMerging(null)} actions={[{ label: '取消', onPress: () => setMerging(null) }, { label: '确认合并', tone: 'primary', onPress: confirmMerge }]} />
  </SafeAreaView>;
}

function MetadataSection({ title, emptyText, items, prefix, maxPinned, onAdd, onRename, onTogglePinned, onDelete }: {
  title: string;
  emptyText: string;
  items: MetadataUsageItem[];
  prefix: string;
  maxPinned: number;
  onAdd: () => void;
  onRename: (item: MetadataUsageItem) => void;
  onTogglePinned: (item: MetadataUsageItem) => void;
  onDelete: (item: MetadataUsageItem) => void;
}) {
  const { readingTheme } = useAppPreferences();
  return <View>
    <View style={styles.sectionHeading}>
      <View><Text style={[styles.sectionTitle, { color: readingTheme.text }]}>{title}</Text><Text style={[styles.sectionCount, { color: readingTheme.secondary }]}>最多置顶 {maxPinned} 个 · 共 {items.length} 个</Text></View>
      <CompactPillButton onPress={onAdd} style={[styles.addButton, { backgroundColor: readingTheme.surface }]}><Text style={[styles.addText, { color: readingTheme.accent }]}>＋ 新增</Text></CompactPillButton>
    </View>
    <View style={[styles.card, { backgroundColor: readingTheme.surface }]}>
      {items.length ? items.map((item) => <View key={item.value} style={[styles.itemRow, { borderBottomColor: readingTheme.border }]}>
        <Pressable accessibilityLabel={`重命名${item.value}`} onPress={() => onRename(item)} style={styles.itemMain}>
          <Text numberOfLines={1} style={[styles.itemName, { color: readingTheme.text }]}>{prefix}{item.value}</Text>
          {item.address && item.address !== item.value ? <Text numberOfLines={1} style={[styles.itemAddress, { color: readingTheme.secondary }]}>{item.address}</Text> : null}
          <Text style={[styles.itemCount, { color: readingTheme.secondary }]}>{item.count} 条记录</Text>
        </Pressable>
        <Pressable accessibilityLabel={item.pinned ? `取消置顶${item.value}` : `置顶${item.value}`} hitSlop={8} onPress={() => onTogglePinned(item)}><Text style={[styles.pin, item.pinned && styles.pinActive]}>{item.pinned ? '★' : '☆'}</Text></Pressable>
        <Pressable accessibilityLabel={`移除${item.value}`} hitSlop={8} onPress={() => onDelete(item)}><Text style={[styles.remove, { color: readingTheme.secondary }]}>×</Text></Pressable>
      </View>) : <Text style={[styles.empty, { color: readingTheme.secondary }]}>{emptyText}</Text>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },

  scroll: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.md, marginBottom: spacing.sm },
  sectionTitle: { fontFamily: fonts.serif, fontSize: 15, fontWeight: '600' }, sectionCount: { marginTop: 2, fontSize: 11 },
  duplicateCheckRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.lg, marginBottom: spacing.sm },
  checkCopy: { flex: 1, marginRight: spacing.sm },
  duplicateSection: { marginTop: spacing.xs }, duplicateHint: { marginTop: 3, marginBottom: spacing.sm, fontSize: 11, lineHeight: 17 },
  duplicateCard: { marginBottom: spacing.sm, padding: spacing.md, borderRadius: radii.md }, duplicateNames: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  duplicateName: { flex: 1, fontSize: 12, fontWeight: '700' }, duplicateSwap: { color: colors.primary, fontSize: 13 }, duplicateReason: { marginTop: spacing.xs, fontSize: 11 },
  duplicateActions: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md, marginTop: spacing.md }, keepButton: { flex: 1, minHeight: 44, justifyContent: 'center' }, mergeAction: { color: colors.primary, fontSize: 11, fontWeight: '700' },
  addButton: { paddingHorizontal: spacing.sm }, addText: { color: colors.primary, fontSize: 11, fontWeight: '700' },
  card: { overflow: 'hidden', borderRadius: radii.md },
  itemRow: { minHeight: 54, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth },
  itemMain: { flex: 1, minWidth: 0, paddingVertical: spacing.sm }, itemName: { fontSize: 12, fontWeight: '600' }, itemAddress: { marginTop: 2, fontSize: 11 }, itemCount: { marginTop: 2, fontSize: 11 },
  pin: { minWidth: 44, minHeight: 44, paddingLeft: spacing.md, color: colors.textFaint, fontSize: 18, lineHeight: 44 }, pinActive: { color: colors.primary }, remove: { minWidth: 44, minHeight: 44, paddingLeft: spacing.md, fontSize: 20, lineHeight: 44 }, empty: { padding: spacing.lg, fontSize: 12, textAlign: 'center' },
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, backgroundColor: colors.overlay },
  editorCard: { width: '100%', maxWidth: 300, padding: spacing.xl, borderRadius: radii.lg },
  editorTitle: { marginBottom: spacing.md, fontFamily: fonts.serif, fontSize: 17, fontWeight: '600', textAlign: 'center' },
  input: { height: 44, paddingHorizontal: spacing.md, borderRadius: radii.md, fontSize: 13 },
  mergeHint: { marginTop: spacing.sm, fontSize: 11, textAlign: 'center' },
  editorActions: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: spacing.md, marginTop: spacing.xl }, editorCancel: { minHeight: 42, justifyContent: 'center', paddingHorizontal: spacing.md }, editorSave: { minWidth: 92 },
  cancel: { fontSize: 12 }, save: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
});
