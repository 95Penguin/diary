import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LoadError, PageLoading, PageState } from '@/components/empty-state';
import { EntryCard } from '@/components/entry-card';
import { EntryLinkDialog } from '@/components/entry-link-dialog';
import { EntryTimestamp } from '@/components/entry-timestamp';
import { CompactPillButton } from '@/components/ui/buttons';
import { FilterStrip } from '@/components/ui/filter-strip';
import { PageHeader } from '@/components/ui/page-header';
import { listRelatedEntries, type RelatedCursor, type RelatedEntry, type RelatedKind } from '@/database/journal-repository';
import type { Entry } from '@/domain/journal';
import { useJournalDataRevision } from '@/hooks/use-journal-data-revision';
import { useLinkSource } from '@/hooks/use-link-source';
import { usePagedList } from '@/hooks/use-paged-list';
import { useAppPreferences } from '@/preferences/app-preferences';
import { spacing } from '@/theme/tokens';
import { formatListDateTime } from '@/utils/date';

const labels: Record<RelatedKind, string> = {
  all: '全部', manual: '手动', day: '当天', place: '同地点', tag: '同标签', anniversary: '往年同日',
};
const empty: Record<RelatedKind, string> = {
  all: '暂无关联记录', manual: '还没有手动关联的记录', day: '当天没有其他记录',
  place: '没有相同地点的记录', tag: '没有相同标签的记录', anniversary: '往年这一天没有记录',
};

function openEntry(entry: Entry) {
  router.push({ pathname: '/entry/[id]', params: { id: entry.id } });
}

export default function RelatedScreen() {
  const { id, kind: initial } = useLocalSearchParams<{ id: string; kind?: string }>();
  const { readingTheme: theme } = useAppPreferences();
  const { source, error, reload } = useLinkSource(id);
  const [kind, setKind] = useState<RelatedKind>(initial === 'manual' ? 'manual' : 'all');
  const revision = useJournalDataRevision(['links', 'entries']);
  const pickerRevision = useRef<number | null>(null);

  function add() {
    pickerRevision.current = revision;
    router.push({ pathname: '/search', params: { linkTo: id } });
  }

  useFocusEffect(useCallback(() => {
    // Cancelling the picker leaves the active filter and scroll position intact.
    if (pickerRevision.current !== null && pickerRevision.current !== revision) setKind('manual');
    pickerRevision.current = null;
  }, [revision]));

  return <SafeAreaView edges={['top', 'bottom']} style={[styles.safe, { backgroundColor: theme.background }]}>
    <PageHeader title="关联记录" action={{ label: '添加', accessibilityLabel: '添加关联记录', onPress: add, disabled: !source || error }} />
    {error ? <LoadError title="暂时无法读取原记录" onRetry={reload} />
      : source === null ? <PageState title="原记录已不存在" />
      : !source ? <PageLoading />
      : <>
        <View style={styles.source}>
          <EntryTimestamp iso={source.occurredAt} style={[styles.date, { color: theme.accent }]} />
          <Text numberOfLines={1} style={[styles.excerpt, { color: theme.secondary }]}>{source.content || '媒体记录'}</Text>
        </View>
        <FilterStrip options={(Object.keys(labels) as RelatedKind[]).map(key => ({
          key, label: labels[key], accessibilityLabel: key === 'manual' ? '手动关联' : labels[key],
          selected: kind === key, onPress: () => setKind(key),
        }))} />
        <RelatedList key={kind} source={source} kind={kind} revision={revision} add={add} />
      </>}
  </SafeAreaView>;
}

function RelatedList({ source, kind, revision, add }: {
  source: Entry; kind: RelatedKind; revision: number; add: () => void;
}) {
  const db = useSQLiteContext();
  const { readingTheme: theme } = useAppPreferences();
  const [target, setTarget] = useState<RelatedEntry | null>(null);
  const read = useCallback(async (cursor: RelatedCursor | null) => {
    const page = await listRelatedEntries(db, source.id, kind, { cursor, limit: 20 });
    return { items: page.entries, next: page.nextCursor };
  }, [db, source.id, kind]);
  const { items, more, error, reload, retry } = usePagedList(read, 0, revision);

  if (error && !items?.length) return <LoadError title="关联记录暂时无法加载" onRetry={reload} />;
  if (!items) return <PageLoading />;
  if (!items.length) return <PageState title={empty[kind]}
    description="可以从已有记录中选择一条，和这一刻关联起来。"
    action={{ label: '添加关联', onPress: add }} />;

  return <>
    <FlatList data={items} keyExtractor={item => item.id} onEndReached={more} onEndReachedThreshold={0.4}
      contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}
      initialNumToRender={8} maxToRenderPerBatch={8} windowSize={7}
      ListFooterComponent={error ? <CompactPillButton onPress={retry} style={{ backgroundColor: theme.surface }}>
        <Text style={[styles.action, { color: theme.accent }]}>加载失败，点按重试</Text>
      </CompactPillButton> : null}
      renderItem={({ item }) => {
        const linked = item.reasons.includes('manual');
        const action = linked ? '解除关联' : '关联';
        return <EntryCard entry={item} showDate onPress={openEntry} footer={
          <View style={styles.footer}>
            <Text style={[styles.reason, { color: theme.secondary }]}>
              {item.reasons.map(key => key === 'manual' ? '手动关联' : labels[key]).join(' · ')}
            </Text>
            <CompactPillButton accessibilityLabel={action + '，' + formatListDateTime(item.occurredAt)}
              onPress={() => setTarget(item)} style={[styles.button, { backgroundColor: theme.surface }]}>
              <Text style={[styles.action, { color: linked ? theme.secondary : theme.accent }]}>{action}</Text>
            </CompactPillButton>
          </View>
        } />;
      }} />
    {target && <EntryLinkDialog source={source} target={target} linked={target.reasons.includes('manual')}
      onClose={() => setTarget(null)} />}
  </>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  source: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.xl, marginTop: spacing.md, marginBottom: spacing.xs },
  date: { fontWeight: '700', fontSize: 11 },
  excerpt: { flex: 1, fontSize: 12 },
  list: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl },
  footer: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center', minHeight: 48, paddingVertical: spacing.sm },
  reason: { flex: 1, fontSize: 11, lineHeight: 17 },
  button: { height: 'auto', minWidth: 52, minHeight: 28, paddingVertical: spacing.xs },
  action: { fontSize: 11, fontWeight: '600' },
});
