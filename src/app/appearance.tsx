import { SectionTitle, settingsLayout, SettingChoice } from '@/components/ui/settings';
import { PageHeader } from '@/components/ui/page-header';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { readingThemes, useAppPreferences, type ReadingThemeName } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';

export default function AppearanceScreen() {
  const { preferences, readingBodyStyle, readingFontFamily, readingTheme, fontScale, updatePreferences } = useAppPreferences();

  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="外观与阅读" />
    <ScrollView contentContainerStyle={settingsLayout.content} showsVerticalScrollIndicator={false}>
      <ThemeChoice value={preferences.readingTheme} onChange={(value) => void updatePreferences({ readingTheme: value })} />
      <View style={[styles.preview, { backgroundColor: readingTheme.surface }]}>
        <Text style={[styles.previewTitle, { color: readingTheme.secondary }]}>实时预览</Text>
        <Text style={[styles.previewText, { color: readingBodyStyle.color, fontFamily: readingFontFamily, fontSize: 15 * fontScale, lineHeight: 24 * fontScale * readingBodyStyle.lineHeightMultiplier, letterSpacing: readingBodyStyle.letterSpacing }]}>今天也值得被认真记录。</Text>
      </View>
      <SectionTitle>文字与排版</SectionTitle>
      <View style={settingsLayout.group}>
        <SettingChoice title="正文字体" value={preferences.readingFont} options={[["serif", "宋体"], ["sans", "黑体"], ["light", "细黑"], ["mono", "等宽"], ["system", "系统"]]} onChange={(value) => void updatePreferences({ readingFont: value })} />
        <SettingChoice title="字体大小" value={preferences.fontSize} options={[["verySmall", "很小"], ["small", "小"], ["standard", "标准"], ["large", "大"], ["veryLarge", "很大"]]} onChange={(value) => void updatePreferences({ fontSize: value })} />
        <SettingChoice title="阅读舒适度" value={preferences.readingComfort} options={[["compact", "紧凑"], ["comfortable", "舒适"], ["spacious", "宽松"]]} onChange={(value) => void updatePreferences({ readingComfort: value })} />
      </View>
      <SectionTitle>图片</SectionTitle>
      <SettingChoice title="保存质量" value={preferences.imageSaveQuality} options={[["original", "原图"], ["high", "高清"], ["compact", "节省空间"]]} onChange={(value) => void updatePreferences({ imageSaveQuality: value })} />
      <Text style={[styles.qualityHint, { color: readingTheme.secondary }]}>原图使用系统提供的最高质量；高清最长边 4096px；节省空间最长边 2048px。选择媒体后会显示预计占用。</Text>
    </ScrollView>
  </SafeAreaView>;
}

function ThemeChoice({ value, onChange }: { value: ReadingThemeName; onChange: (value: ReadingThemeName) => void }) {
  const { readingTheme } = useAppPreferences();
  return <View style={[styles.themeRow, { backgroundColor: readingTheme.surface }]}>
    <Text style={[styles.choiceTitle, { color: readingTheme.text }]}>背景主题</Text>
    <ScrollView horizontal contentContainerStyle={styles.themeChoices} showsHorizontalScrollIndicator={false}>
      {(Object.entries(readingThemes) as [ReadingThemeName, (typeof readingThemes)[ReadingThemeName]][]).map(([key, theme]) => {
        const selected = value === key;
        return <Pressable accessibilityLabel={`${theme.label}主题`} accessibilityRole="radio" accessibilityState={{ checked: selected }} key={key} onPress={() => onChange(key)} style={styles.themeChoice}>
          <View style={[styles.themeSwatch, { backgroundColor: theme.background, borderColor: selected ? readingTheme.accent : theme.border }, selected && styles.themeSwatchActive]}><View style={[styles.themeSwatchInner, { backgroundColor: theme.surface }]} /></View>
          <Text style={[styles.themeLabel, { color: selected ? readingTheme.accent : readingTheme.secondary }, selected && styles.themeLabelActive]}>{theme.label}</Text>
        </Pressable>;
      })}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  qualityHint: { marginTop: spacing.sm, paddingHorizontal: spacing.sm, fontSize: 11, lineHeight: 18 },
  choiceTitle: { fontSize: 12, lineHeight: 30, fontWeight: '600' },
  themeRow: { minHeight: 88, marginBottom: spacing.sm, paddingLeft: spacing.md, borderRadius: radii.md },
  themeChoices: { alignItems: 'center', gap: spacing.md, paddingLeft: spacing.sm, paddingRight: spacing.md, paddingBottom: spacing.sm },
  themeChoice: { minWidth: 44, minHeight: 52, alignItems: 'center', justifyContent: 'center' },
  themeSwatch: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 16 },
  themeSwatchActive: { borderWidth: 2 },
  themeSwatchInner: { width: 12, height: 12, borderRadius: 6 },
  themeLabel: { marginTop: 3, fontSize: 11 },
  themeLabelActive: { fontWeight: '700' },
  preview: { marginBottom: spacing.sm, padding: spacing.lg, borderRadius: radii.md },
  previewTitle: { fontSize: 11 },
  previewText: { marginTop: spacing.sm },
});
