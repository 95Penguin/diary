import { Image } from 'expo-image';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { ProfileField } from '@/components/profile-editor';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, fonts, radii, spacing } from '@/theme/tokens';

export function ProfileHeader({ onEdit }: { onEdit: (field: ProfileField) => void }) {
  const { preferences, readingTheme } = useAppPreferences();
  return <View style={styles.row}>
    <Pressable accessibilityRole="button" accessibilityLabel="修改头像" onPress={() => onEdit('avatar')}>
      {preferences.avatarUri
        ? <Image source={preferences.avatarUri} contentFit="cover" style={styles.avatar} />
        : <View style={[styles.avatar, styles.placeholder]}><Text style={styles.initial}>{preferences.nickname.slice(0, 1)}</Text></View>}
    </Pressable>
    <View style={styles.info}>
      <Pressable accessibilityRole="button" accessibilityLabel="编辑昵称" onPress={() => onEdit('nickname')}
        hitSlop={{ top: 8, bottom: 2 }} style={({ pressed }) => [styles.field, pressed && { backgroundColor: readingTheme.surface }]}>
        <Text numberOfLines={1} style={[styles.name, { color: readingTheme.text }]}>{preferences.nickname}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="编辑个性签名" onPress={() => onEdit('signature')}
        hitSlop={{ top: 2, bottom: 8 }} style={({ pressed }) => [styles.field, pressed && { backgroundColor: readingTheme.surface }]}>
        <Text numberOfLines={1} style={[styles.signature, { color: readingTheme.secondary }]}>{preferences.signature || '把日子慢慢收好。'}</Text>
      </Pressable>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm },
  avatar: { width: 48, height: 48, borderRadius: 24 },
  placeholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary },
  initial: { color: '#FFFFFF', fontFamily: fonts.serif, fontSize: 18, fontWeight: '600' },
  info: { flex: 1, minWidth: 0, gap: spacing.xs },
  field: { minHeight: 24, justifyContent: 'center', borderRadius: radii.sm },
  name: { fontFamily: fonts.serif, fontSize: 16, lineHeight: 21, fontWeight: '600' },
  signature: { fontSize: 12, lineHeight: 16 },
});
