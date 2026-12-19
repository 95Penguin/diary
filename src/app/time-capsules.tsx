import { PeriodTabs } from '@/components/ui/period-tabs';
import { LoadError, PageLoading } from '@/components/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { SafeAreaView } from 'react-native-safe-area-context';

import { listTimeCapsules, type TimeCapsule, type TimeCapsuleStatus } from '@/database/time-capsule-repository';
import { hasCapsuleDraft } from '@/database/time-capsule-draft';
import { useLocalDay } from '@/hooks/use-local-day';
import { useTimeCapsuleRefresh } from '@/hooks/use-time-capsule-refresh';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { dateKey, formatShortDateTime, formatTime } from '@/utils/date';

const TABS: { value: TimeCapsuleStatus; label: string }[] = [
  { value: 'locked', label: '未到期' }, { value: 'ready', label: '可开启' }, { value: 'opened', label: '已开启' },
];

export default function TimeCapsulesScreen() {
  const db = useSQLiteContext();
  const { readingTheme } = useAppPreferences();
  const [capsules, setCapsules] = useState<TimeCapsule[]>([]);
  const [hasDraft, setHasDraft] = useState(false);
  const [tab, setTab] = useState<TimeCapsuleStatus>('locked');
  const [loading, setLoading] = useState(true);
  const today = useLocalDay();
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const load = useCallback(async (showLoading = false) => {
    const request = ++generation.current;
    if (showLoading) setLoading(true);
    try {
      const [next, draft] = await Promise.all([listTimeCapsules(db), hasCapsuleDraft(db)]);
      if (request !== generation.current) return;
      setCapsules(next);
      setHasDraft(draft);
      setError(false);
    } catch {
      if (request === generation.current) setError(true);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [db]);
  // The repository returns unopened capsules ordered by their agreed opening time.
  useTimeCapsuleRefresh(capsules.find(item => item.status === 'locked')?.openAt, load);
  const visible = useMemo(() => capsules.filter((item) => item.status === tab), [capsules, tab]);
  const counts = useMemo(() => new Map(TABS.map((item) => [item.value, capsules.filter((capsule) => capsule.status === item.value).length])), [capsules]);
  const ready = counts.get('ready') ?? 0;

  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="时间胶囊" action={{
      label: hasDraft ? '继续写' : '＋ 写一枚', accessibilityLabel: hasDraft ? '继续编写时间胶囊' : '写一枚时间胶囊',
      onPress: () => router.push('/time-capsule-compose' as Href),
    }} />
    <View style={styles.tabs}>
      <PeriodTabs selected={tab} onSelect={setTab} options={TABS.map(item => ({
        ...item, label: item.label + (counts.get(item.value) ? ' ' + counts.get(item.value) : ''),
      }))} />
    </View>
    {loading ? <PageLoading /> : error ? <LoadError title="时间胶囊读取失败" onRetry={() => void load(true)} /> :
      <FlatList data={visible} extraData={today} keyExtractor={(item) => item.id}
        contentContainerStyle={[styles.list, !visible.length && styles.emptyList]} showsVerticalScrollIndicator={false}
        renderItem={({ item }) => <CapsuleCard capsule={item} today={today} />}
        ListEmptyComponent={<View style={styles.empty}>
          {tab === 'locked' && ready > 0 ? <>
            <Text style={[styles.emptyTitle, { color: readingTheme.text }]}>有 {ready} 枚胶囊可以开启了</Text>
            <Pressable accessibilityRole="button" onPress={() => setTab('ready')} style={styles.emptyButton}>
              <Text style={styles.emptyButtonText}>查看到期胶囊</Text>
            </Pressable>
          </> : <>
            <Text style={[styles.emptyTitle, { color: readingTheme.text }]}>
              {tab === 'locked' ? '还没有等待未来的胶囊' : tab === 'ready' ? '暂时没有可以开启的胶囊' : '还没有开启过胶囊'}
            </Text>
            <Text style={[styles.emptyText, { color: readingTheme.secondary }]}>
              {tab === 'locked' ? '给未来的自己留下一些话吧。' : tab === 'ready' ? '到了约定时间，它会安静地出现在这里。' : '开启过的内容会保存在这里。'}
            </Text>
            {tab === 'locked' && <Pressable accessibilityRole="button" onPress={() => router.push('/time-capsule-compose' as Href)} style={styles.emptyButton}>
              <Text style={styles.emptyButtonText}>{hasDraft ? '继续写草稿' : capsules.length ? '写一枚胶囊' : '写第一枚胶囊'}</Text>
            </Pressable>}
          </>}
        </View>}
      />}
  </SafeAreaView>;
}

function CapsuleCard({ capsule, today }: { capsule: TimeCapsule; today: string }) {
  const { readingTheme } = useAppPreferences();
  const opened = capsule.status === 'opened' && capsule.openedAt;
  const date = opened ? '开启于 ' + formatShortDateTime(opened)
    : capsule.status === 'locked' ? remainingLabel(capsule.openAt, today) : '约定 ' + formatShortDateTime(capsule.openAt);
  return <Pressable accessibilityRole="button" onPress={() => router.push(('/time-capsule/' + encodeURIComponent(capsule.id)) as Href)}
    style={({ pressed }) => [styles.card, { backgroundColor: readingTheme.surface }, capsule.status === 'ready' && styles.readyCard, pressed && styles.pressed]}>
    <View style={styles.cardHeader}>
      <Text style={[styles.status, { color: readingTheme.accent }]}>{capsule.status === 'locked' ? '锁定中' : capsule.status === 'ready' ? '可以开启' : '已开启'}</Text>
      <Text style={[styles.cardTime, { color: readingTheme.secondary }]}>{date}</Text>
    </View>
    <Text numberOfLines={2} style={[styles.cardTitle, { color: readingTheme.text }]}>{capsule.title}</Text>
    {opened && <Text numberOfLines={2} style={[styles.preview, { color: readingTheme.secondary }]}>{capsule.content}</Text>}
    <Text style={[styles.lockedHint, { color: readingTheme.secondary }]}>写于 {formatShortDateTime(capsule.createdAt)}</Text>
  </Pressable>;
}

function remainingLabel(openAt: string, today: string) {
  const tomorrow = new Date(today + 'T12:00:00');
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day = dateKey(openAt);
  if (day === today) return '今天 ' + formatTime(openAt) + ' 可开启';
  if (day === dateKey(tomorrow.toISOString())) return '明天 ' + formatTime(openAt) + ' 可开启';
  const days = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
  return formatShortDateTime(openAt) + ' · 还有 ' + days + ' 天';
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  tabs: { marginHorizontal: spacing.xl, marginVertical: spacing.sm },
  list: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl }, emptyList: { flexGrow: 1 }, card: { marginBottom: spacing.sm, padding: spacing.lg, borderRadius: radii.lg }, readyCard: { borderWidth: 1, borderColor: '#C9A85D' }, pressed: { opacity: 0.62 }, cardHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }, status: { color: colors.primary, fontSize: 11, fontWeight: '800', letterSpacing: 1 }, cardTime: { fontSize: 11 }, cardTitle: { marginTop: spacing.md, fontFamily: fonts.serif, fontSize: 16, lineHeight: 23, fontWeight: '600' }, lockedHint: { marginTop: spacing.sm, fontSize: 11 }, preview: { marginTop: spacing.sm, fontSize: 11, lineHeight: 18 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl }, emptyTitle: { fontFamily: fonts.serif, fontSize: 17, fontWeight: '600' }, emptyText: { marginTop: spacing.sm, fontSize: 11, lineHeight: 18, textAlign: 'center' }, emptyButton: { marginTop: spacing.xl, paddingHorizontal: spacing.xl, paddingVertical: spacing.md, borderRadius: radii.pill, backgroundColor: colors.primary }, emptyButtonText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
});
