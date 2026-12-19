import * as Location from 'expo-location';
import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useRef, useState } from 'react';
import { AppState, FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { showAppDialog } from '@/components/app-dialog-host';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { ButtonLabel, PrimaryButton, SecondaryButton } from '@/components/ui/buttons';
import { PeriodTabs } from '@/components/ui/period-tabs';
import { SettingChoice, SettingRow } from '@/components/ui/settings';
import { applyCoordinatesToLocations, listPendingFootprintEntries, PENDING_FOOTPRINT_PAGE_SIZE } from '@/database/journal-repository';
import type { PendingFootprintEntry, PendingLocationGroup } from '@/domain/journal';
import { usePagedList } from '@/hooks/use-paged-list';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { formatListDateTime } from '@/utils/date';
import type { CoordinatePrivacyChoice } from '@/utils/location-privacy';
import { previewLocations, requiresManualLocation, type LocationPreview } from '@/utils/pending-locations';

type Props = {
  count: number;
  entries: PendingFootprintEntry[];
  groups: PendingLocationGroup[];
  onBusyChange: (busy: boolean) => void;
};
type Mode = 'manual' | 'batch';
type Stage = 'browse' | 'confirm' | 'preview';
const tabs = [{ value: 'manual', label: '逐条定位' }, { value: 'batch', label: '智能补点' }] as const;
const privacyOptions = [['nameOnly', '只存名称'], ['approximate', '约 1 公里'], ['precise', '精确']] as const;

export function PendingLocations(props: Props) {
  const [visible, setVisible] = useState(false);
  if (!props.count) return null;
  return <View style={styles.entry}>
    <SettingRow title={props.count + ' 条日记待补点'} description={'全部时间 · ' + props.groups.length + ' 个地点缺少坐标'}
      onPress={() => setVisible(true)} />
    {visible && <PendingSheet {...props} close={() => setVisible(false)} />}
  </View>;
}

function PendingEntries({ entries, query, close }: Pick<Props, 'entries'> & { query: string; close: () => void }) {
  const db = useSQLiteContext();
  const { readingTheme: theme } = useAppPreferences();
  const read = useCallback(async (cursor: PendingFootprintEntry | null) => {
    const items = cursor || query ? await listPendingFootprintEntries(db, cursor ?? undefined, query) : entries;
    return { items, next: items.length === PENDING_FOOTPRINT_PAGE_SIZE ? items.at(-1)! : null };
  }, [db, entries, query]);
  const page = usePagedList(read, query ? 180 : 0);
  return <FlatList data={page.items} keyExtractor={item => item.id} keyboardShouldPersistTaps="handled"
    onEndReached={page.more} style={styles.list}
    ListEmptyComponent={!page.error ? <Text style={[styles.note, { color: theme.secondary }]}>
      {page.items ? '没有匹配的日记' : '正在读取…'}
    </Text> : null}
    ListFooterComponent={page.error ? <SecondaryButton onPress={() => void page.reload()}>
      <ButtonLabel tone="secondary">读取失败，点击重试</ButtonLabel>
    </SecondaryButton> : null}
    renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => {
      close();
      router.push({ pathname: '/compose', params: { id: item.id } });
    }} style={[styles.row, { borderBottomColor: theme.border }]}>
      <View style={styles.list}>
        <Text numberOfLines={1} style={[styles.name, { color: theme.text }]}>{item.locationName}</Text>
        <Text numberOfLines={1} style={[styles.note, { color: theme.secondary }]}>
          {formatListDateTime(item.occurredAt)} {item.content}
        </Text>
      </View>
      <ButtonLabel tone="secondary">去定位 ›</ButtonLabel>
    </Pressable>} />;
}

function PendingSheet({ count, entries, groups, onBusyChange, close }: Props & { close: () => void }) {
  const db = useSQLiteContext();
  const { readingTheme: theme, preferences } = useAppPreferences();
  const [mode, setMode] = useState<Mode>('manual');
  const [stage, setStage] = useState<Stage>('browse');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(new Set<string>());
  const [choice, setChoice] = useState<CoordinatePrivacyChoice>('nameOnly');
  const [includeDrafts, setIncludeDrafts] = useState(false);
  const [matches, setMatches] = useState<LocationPreview[]>([]);
  const [approved, setApproved] = useState(new Set<string>());
  const [progress, setProgress] = useState('');
  const [message, setMessage] = useState('');
  const task = useRef<{ cancelled: boolean; saving: boolean } | null>(null);
  const privacy = preferences.locationPrivacyMode === 'ask' ? choice : preferences.locationPrivacyMode;
  const selectedGroups = groups.filter(group => selected.has(group.locationName));
  const search = query.trim().toLowerCase();
  const filtered = search ? groups.filter(group => group.locationName.toLowerCase().includes(search)) : groups;
  const preview = stage === 'preview';
  const updates = matches.flatMap(row => row.point && approved.has(row.locationName)
    ? [{ locationName: row.locationName, ...row.point }] : []);

  const cancelTask = useCallback(() => {
    const current = task.current;
    if (!current) return;
    current.cancelled = true;
    if (current.saving) { setProgress('正在取消…'); return; }
    task.current = null;
    setProgress('');
    setMessage('已取消查询，没有修改日记。');
    onBusyChange(false);
  }, [onBusyChange]);

  useFocusEffect(useCallback(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') cancelTask();
    });
    return () => { subscription.remove(); cancelTask(); };
  }, [cancelTask]));

  function back() {
    if (task.current) { cancelTask(); return; }
    if (stage === 'browse') { close(); return; }
    setMessage('');
    setMatches([]);
    setApproved(new Set());
    setStage('browse');
  }

  async function run(saving: boolean) {
    if (task.current || privacy === 'nameOnly' || AppState.currentState !== 'active') return;
    if (Platform.OS === 'web') {
      setMessage('网页版暂不支持地点查询，请在手机上补点。');
      return;
    }
    if (saving ? !updates.length : !selectedGroups.length) return;
    const job = { cancelled: false, saving };
    task.current = job;
    const cancelled = () => job.cancelled || AppState.currentState !== 'active';
    setMessage('');
    setProgress(saving ? '正在保存…' : '正在准备查询…');
    onBusyChange(true);
    try {
      if (saving) {
        const changed = await applyCoordinatesToLocations(db, updates, { includeDrafts, cancelled });
        task.current = null;
        onBusyChange(false);
        close();
        void showAppDialog({
          title: '补点完成',
          message: '已补全 ' + changed.entries + ' 条日记' + (includeDrafts ? '和 ' + changed.drafts + ' 份草稿' : '') + '，已有坐标保持不变。',
        });
        return;
      }
      if (Platform.OS === 'android') {
        let permission = await Location.getForegroundPermissionsAsync();
        if (cancelled()) return;
        if (!permission.granted && permission.canAskAgain) permission = await Location.requestForegroundPermissionsAsync();
        if (cancelled()) return;
        if (!permission.granted) {
          setMessage('地址查询需要位置权限。请在系统设置中允许拾时使用位置，或返回逐条定位。');
          return;
        }
      }
      const report = (n: number) => setProgress('正在查询地点 ' + n + ' / ' + selectedGroups.length);
      report(0);
      const result = await previewLocations(selectedGroups, privacy, Location, cancelled, report);
      if (cancelled()) return;
      setMatches(result);
      setApproved(new Set());
      setStage('preview');
    } catch {
      if (task.current === job) setMessage(job.cancelled ? '已取消，没有保存修改。' :
        saving ? '坐标未保存，请稍后重试。' : '地点服务暂时不可用，请稍后重试。');
    } finally {
      if (task.current === job) {
        task.current = null;
        onBusyChange(false);
        setProgress('');
      }
    }
  }

  function toggle(name: string) {
    const update = preview ? setApproved : setSelected;
    update(previous => {
      const next = new Set(previous);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  const note = [styles.note, { color: theme.secondary }];
  return <BottomSheet visible onClose={back} backgroundColor={theme.background} contentHeight={540} sheetStyle={styles.sheet}>
    <View style={styles.heading}>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>
        {preview ? '核对查询结果' : stage === 'confirm' ? '确认查询地点' : '待补点'}
      </Text>
      <Pressable accessibilityRole="button" style={styles.close} onPress={back}>
        <ButtonLabel tone="secondary">{progress ? '取消任务' : stage === 'browse' ? '关闭' : '返回'}</ButtonLabel>
      </Pressable>
    </View>
    {progress ? <View style={styles.center}>
      <Text accessibilityLiveRegion="polite" style={[styles.name, { color: theme.text }]}>{progress}</Text>
    </View> : <>
      {stage === 'browse' && <>
        <Text style={note}>共有 {count} 条日记缺少坐标，可逐条选择位置，也可按名称批量查找。</Text>
        <PeriodTabs options={tabs} selected={mode} onSelect={setMode} />
        <TextInput accessibilityLabel="搜索待补点地点" placeholder="搜索地点名称" value={query} onChangeText={setQuery}
          placeholderTextColor={theme.secondary} style={[styles.input, { backgroundColor: theme.surface, color: theme.text }]} />
      </>}
      {stage === 'confirm' ? <ScrollView style={styles.list} contentContainerStyle={styles.content}>
        <Text style={note}>确认后，系统地点服务会查询以下 {selectedGroups.length} 个名称及匹配地址。日记正文不会发送，核对结果后才保存坐标。</Text>
        {preferences.locationPrivacyMode === 'ask' ?
          <SettingChoice title="保存精度" value={choice} options={privacyOptions} onChange={setChoice} />
          : <Text style={[styles.name, { color: theme.text }]}>保存精度 · {privacyOptions.find(item => item[0] === privacy)?.[1]}</Text>}
        {privacy === 'nameOnly' && <Text style={note}>
          {preferences.locationPrivacyMode === 'ask' ? '只存名称时不会查询位置。' : '当前只保存地点名，如需补点请先调整“地点隐私与体检”设置。'}
        </Text>}
        {selectedGroups.map(group => <Text key={group.locationName} style={[styles.name, { color: theme.text }]}>
          {group.locationName} · {group.count} 条日记
        </Text>)}
      </ScrollView> : mode === 'manual' ?
        <PendingEntries entries={entries} query={query.trim()} close={close} /> : <>
          {preview && <Text style={note}>请勾选核对无误的地点，补全全库同名日记缺失的坐标。同名不同址时，请返回逐条定位。</Text>}
          <FlatList<PendingLocationGroup | LocationPreview> key={stage} style={styles.list}
            data={preview ? matches : filtered} keyExtractor={item => item.locationName} keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<Text style={note}>没有匹配的地点</Text>}
            renderItem={({ item }) => {
              const disabled = 'point' in item ? !item.point : requiresManualLocation(item.locationName);
              const checked = (preview ? approved : selected).has(item.locationName);
              const hint = 'detail' in item ? item.detail : disabled ? '名称不明确，请逐条定位' : '';
              return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked, disabled }}
                disabled={disabled} onPress={() => toggle(item.locationName)} style={[styles.row, { borderBottomColor: theme.border }]}>
                <View style={styles.list}>
                  <Text style={[styles.name, { color: theme.text }]}>{item.locationName} · {item.count} 条</Text>
                  {!!hint && <Text style={note}>{hint}</Text>}
                </View>
                {!disabled && <Text style={[styles.check, { color: checked ? theme.accent : theme.secondary }]}>{checked ? '☑' : '□'}</Text>}
              </Pressable>;
            }} />
          {preview && <SettingRow title="同时补全同名草稿" checked={includeDrafts} onPress={() => setIncludeDrafts(!includeDrafts)} />}
        </>}
      {!!message && <Text accessibilityLiveRegion="polite" style={[styles.note, { color: theme.danger }]}>{message}</Text>}
      {mode === 'batch' && (stage === 'browse' ?
        <PrimaryButton disabled={!selectedGroups.length} onPress={() => setStage('confirm')}>
          <ButtonLabel>下一步 · 已选 {selectedGroups.length} 个地点</ButtonLabel>
        </PrimaryButton> : preview ?
          <PrimaryButton disabled={!updates.length} onPress={() => void run(true)}>
            <ButtonLabel>确认保存 {updates.length} 个地点</ButtonLabel>
          </PrimaryButton> : privacy === 'nameOnly' ?
            <SecondaryButton onPress={back}><ButtonLabel tone="secondary">保留名称，返回列表</ButtonLabel></SecondaryButton> :
            <PrimaryButton onPress={() => void run(false)}><ButtonLabel>确认并查询</ButtonLabel></PrimaryButton>)}
    </>}
  </BottomSheet>;
}

const styles = StyleSheet.create({
  entry: { marginTop: spacing.sm },
  sheet: { paddingTop: spacing.lg, paddingHorizontal: spacing.xl, gap: spacing.sm },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  title: { fontFamily: fonts.serif, fontSize: 17, fontWeight: '600', flexShrink: 1 },
  close: { minHeight: 44, minWidth: 44, alignItems: 'flex-end', justifyContent: 'center' },
  input: { minHeight: 44, borderRadius: radii.md, paddingHorizontal: spacing.md, fontSize: 13 },
  name: { fontSize: 13, fontWeight: '600', lineHeight: 20 },
  note: { fontSize: 11, lineHeight: 17 },
  list: { flex: 1 },
  row: { minHeight: 52, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth },
  content: { gap: spacing.md, paddingVertical: spacing.sm },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  check: { fontSize: 18 },
});
