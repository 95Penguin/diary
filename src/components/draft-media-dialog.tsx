import { Platform } from 'react-native';

import { AppDialog } from '@/components/app-dialog';
import type { DraftMediaSource } from '@/utils/draft-media';

type Props = {
  visible: boolean;
  limit: number;
  onClose: () => void;
  onSelect: (source: DraftMediaSource) => Promise<void>;
};

export function DraftMediaDialog({ visible, limit, onClose, onSelect }: Props) {
  function option(label: string, source: DraftMediaSource) {
    return { label, onPress: () => { onClose(); return onSelect(source); } };
  }
  const actions = [option('相册', 'album'), option('拍照', 'camera')];
  if (Platform.OS === 'android') actions.push(option('录像', 'video'));
  return <AppDialog visible={visible} title="添加图片或视频" onClose={onClose} actions={actions}
    message={`最多添加 ${limit} 个。${Platform.OS === 'ios' ? '可在相机中切换照片或视频模式。' : ''}`} />;
}
