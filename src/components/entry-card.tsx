import { memo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { BookmarkIcon } from '@/components/bookmark-icon';
import type { Entry } from '@/domain/journal';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { formatShortDateTime, formatTime } from '@/utils/date';
import { useAppPreferences } from '@/preferences/app-preferences';
import { EntryTimestamp } from '@/components/entry-timestamp';
import { MediaThumbnail } from '@/components/media-view';

type EntryCardProps = {
  entry: Entry;
  footer?: ReactElement;
  showDate?: boolean;
  onPress: (entry: Entry) => void;
  onLongPress?: (entry: Entry) => void;
  onRemoveFavorite?: (entry: Entry) => void;
  highlighted?: boolean;
};

export const EntryCard = memo(function EntryCard({
  entry, onPress, onLongPress, onRemoveFavorite, footer, highlighted = false, showDate = false,
}: EntryCardProps) {
  const { fontScale, readingBodyStyle, readingFontFamily, readingTheme } = useAppPreferences();
  const latest = entry.followUps.at(-1);
  const followUpCount = entry.followUpCount ?? entry.followUps.length;
  const showRemove = !!entry.favoritedAt && !!onRemoveFavorite;
  const card = (
    <Pressable accessibilityRole="button" accessibilityHint={onLongPress ? '长按可编辑或删除' : undefined} delayLongPress={450} onPress={() => onPress(entry)} onLongPress={onLongPress ? () => onLongPress(entry) : undefined} style={({ pressed }) => [styles.card, highlighted && { backgroundColor: readingTheme.accentSoft }, pressed && styles.pressed]}>
      <View style={styles.rail}><View style={[styles.dot, { backgroundColor: readingTheme.accent, borderColor: readingTheme.background }]} /><View style={[styles.line, { backgroundColor: readingTheme.border }]} /></View>
      <View style={[styles.content, { borderBottomColor: readingTheme.border }, footer && styles.withFooter]}>
        <View style={[styles.meta, showRemove && styles.metaWithButton]}>
          {showDate
            ? <EntryTimestamp iso={entry.occurredAt} style={[styles.time, { color: readingTheme.accent }]} />
            : <Text style={[styles.time, { color: readingTheme.accent }]}>{formatTime(entry.occurredAt)}</Text>}
          <View style={[styles.badges, showDate && styles.compactBadges]}>
            {entry.mood || entry.weather ? <Text numberOfLines={showDate ? 1 : undefined} style={[styles.mood, showDate && { flexShrink: 1 }, { color: readingTheme.secondary }]}>{[entry.mood, entry.weather].filter(Boolean).join(' · ')}</Text> : null}
            {entry.favoritedAt && !showRemove ? <BookmarkIcon variant="list" /> : null}
          </View>
        </View>
        <View style={styles.summary}>
          {entry.images[0] ? <MediaThumbnail media={entry.images[0]} allowRuntimeVideoPoster style={styles.thumbnail} /> : null}
          {entry.content ? <Text numberOfLines={entry.images.length ? 3 : 5} style={[styles.body, { color: readingBodyStyle.color, fontFamily: readingFontFamily, fontSize: 15 * fontScale, lineHeight: 23 * fontScale * readingBodyStyle.lineHeightMultiplier, letterSpacing: readingBodyStyle.letterSpacing }]}>{entry.content}</Text> : null}
        </View>
        {entry.locationName ? <Text numberOfLines={1} style={[styles.location, { color: readingTheme.secondary }]}>⌖ {entry.locationName}</Text> : null}
        {latest ? (
          <View style={[styles.followUp, { backgroundColor: readingTheme.surface }]}>
            <Text numberOfLines={1} style={[styles.followUpText, { color: readingTheme.secondary }]}>↳ {latest.content.trim() || '查看后续媒体'}</Text>
            <Text style={[styles.followUpCount, { color: readingTheme.secondary }]}>{followUpCount > 1 ? `共 ${followUpCount} 条` : formatShortDateTime(latest.createdAt)}</Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
  if (!footer && !showRemove) return card;
  return <View>
    {card}
    {showRemove && <Pressable accessibilityRole="button" accessibilityLabel="取消收藏"
      onPress={() => onRemoveFavorite(entry)}
      style={({ pressed }) => [styles.removeFavorite, pressed && styles.pressed]}>
      <BookmarkIcon variant="list" />
    </Pressable>}
    {footer && <View style={[styles.footer, { borderBottomColor: readingTheme.border }]}>{footer}</View>}
  </View>;
});

const styles = StyleSheet.create({
  card: { flexDirection: 'row', minHeight: 72 },
  pressed: { opacity: 0.68 },
  highlighted: { backgroundColor: colors.primarySoft },
  withFooter: { paddingBottom: 0, borderBottomWidth: 0 },
  footer: { marginLeft: 26, borderBottomWidth: StyleSheet.hairlineWidth },
  rail: { width: 26, alignItems: 'center' },
  dot: { width: 9, height: 9, marginTop: 13, borderRadius: 5, backgroundColor: colors.primary, borderWidth: 3, borderColor: colors.primarySoft },
  line: { width: 1, flex: 1, marginTop: 4, backgroundColor: colors.border },
  content: { flex: 1, paddingTop: spacing.sm, paddingBottom: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.xs },
  metaWithButton: { minHeight: 28, paddingRight: 44, marginBottom: spacing.sm },
  removeFavorite: { position: 'absolute', top: 0, right: 0, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  compactBadges: { flexShrink: 1, marginLeft: spacing.sm },
  time: { color: colors.primary, fontSize: 12, fontWeight: '700' }, badges: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, mood: { color: colors.textSecondary, fontSize: 10 },
  summary: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }, body: { flex: 1, color: colors.text, fontFamily: fonts.serif, fontSize: 15, lineHeight: 23, includeFontPadding: false },
  thumbnail: { width: 68, height: 68, borderRadius: radii.sm, backgroundColor: 'transparent' },
  location: { marginTop: spacing.xs, color: colors.textFaint, fontSize: 11 },
  followUp: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: 6, paddingHorizontal: spacing.sm, paddingVertical: 6, borderRadius: radii.sm, backgroundColor: colors.surfaceMuted },
  followUpCount: { color: colors.textFaint, fontSize: 11 },
  followUpText: { flex: 1, color: colors.textSecondary, fontSize: 12, lineHeight: 18 },
});
