import type { Href } from 'expo-router';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PageHeader } from '@/components/ui/page-header';
import { SettingRow, settingsLayout } from '@/components/ui/settings';
import { useAppPreferences } from '@/preferences/app-preferences';

const items: { title: string; description: string; route: Href }[] = [
  { title: '模板管理', description: '创建自己的模板，或修改系统模板', route: '/templates' as Href },
  { title: '地点与标签管理', description: '地点合并、别名、置顶，以及标签整理', route: '/metadata' as Href },
  { title: '地点隐私与体检', description: '管理坐标隐私，并检查地点数据质量', route: '/location-health' as Href },
  { title: '批量整理', description: '批量修改标签、地点、收藏或移入回收站', route: '/batch-manage' as Href },
];

export default function ContentManagementScreen() {
  const { readingTheme } = useAppPreferences();
  return <SafeAreaView style={{ flex: 1, backgroundColor: readingTheme.background }}>
    <PageHeader title="内容管理" />
    <ScrollView contentContainerStyle={settingsLayout.content} showsVerticalScrollIndicator={false}>
      <View style={settingsLayout.group}>
        <Text style={{ color: readingTheme.secondary, fontSize: 12, lineHeight: 18 }}>批量修改或清理历史坐标前，建议先导出一份完整 ZIP 备份。</Text>
        {items.map((item) => <SettingRow key={item.title} {...item} />)}
      </View>
    </ScrollView>
  </SafeAreaView>;
}
