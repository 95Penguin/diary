import type { Href } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PageHeader } from '@/components/ui/page-header';
import { SettingRow, settingsLayout } from '@/components/ui/settings';
import { useAppPreferences } from '@/preferences/app-preferences';

const destinations: { title: string; description: string; route: Href }[] = [
  { title: '草稿箱', description: '继续编辑尚未保存的内容', route: '/drafts' as Href },
  { title: '收藏', description: '查看标记过的重要时刻', route: '/favorites' as Href },
  { title: '媒体浏览', description: '按年月查看记录中的图片和视频', route: '/media-library' as Href },
  { title: '内容管理', description: '批量管理、标签与地点', route: '/content-management' as Href },
];

export default function MyContentScreen() {
  const { readingTheme } = useAppPreferences();

  return <SafeAreaView style={{ flex: 1, backgroundColor: readingTheme.background }}>
    <PageHeader title="我的内容" />
    <ScrollView contentContainerStyle={settingsLayout.content} showsVerticalScrollIndicator={false}>
      <View style={settingsLayout.group}>
        {destinations.map((item) => <SettingRow key={item.title} {...item} />)}
      </View>
    </ScrollView>
  </SafeAreaView>;
}
