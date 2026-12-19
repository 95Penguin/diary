import { useSQLiteContext } from 'expo-sqlite';

import { AppDialog } from '@/components/app-dialog';
import { setEntryLink } from '@/database/journal-repository';
import type { Entry } from '@/domain/journal';
import { formatListDateTime } from '@/utils/date';

type LinkTarget = Pick<Entry, 'id' | 'occurredAt' | 'content'>;

type Props = {
  source: LinkTarget;
  target: LinkTarget;
  linked?: boolean;
  onClose: () => void;
  onSuccess?: () => void;
};

function preview(entry: LinkTarget) {
  const body = Array.from(entry.content.slice(0, 100).trim().replace(/\s+/g, ' '));
  const text = body.length > 24 ? body.slice(0, 24).join('') + '…' : body.join('');
  return formatListDateTime(entry.occurredAt) + '\n' + (text || '媒体记录');
}

export function EntryLinkDialog({ source, target, linked, onClose, onSuccess }: Props) {
  const db = useSQLiteContext();
  const note = linked ? '两条记录都会保留，仍可能因日期、地点或标签相同而出现在列表中。' : '关联后，可以从任一条记录找到另一条。';
  return <AppDialog visible title={linked ? '解除这两条记录的关联？' : '关联这两条记录？'}
    message={[preview(source), preview(target), note].join('\n\n')} onClose={onClose}
    actions={[
      { label: '取消', onPress: onClose },
      { label: linked ? '解除关联' : '确认关联', tone: 'primary', onPress: async () => {
        await setEntryLink(db, source.id, target.id, !linked);
        onClose();
        onSuccess?.();
      } },
    ]} />;
}
