import { Linking } from 'react-native';
import { useCallback, useRef, useState } from 'react';
import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';

import { showAppDialog } from '@/components/app-dialog-host';
import {
  createTimeCapsuleReply,
  deleteTimeCapsule,
  deleteTimeCapsuleReply,
  getTimeCapsule,
  openTimeCapsule,
  type TimeCapsule,
} from '@/database/time-capsule-repository';
import { cancelTimeCapsuleNotification, checkTimeCapsuleReminder, toggleTimeCapsuleNotification } from '@/utils/time-capsule-notifications';
import { useTimeCapsuleRefresh } from './use-time-capsule-refresh';

export function useTimeCapsuleDetail(id: string) {
  const db = useSQLiteContext();
  const [capsule, setCapsule] = useState<TimeCapsule | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const generation = useRef(0);
  const toggling = useRef(false);

  const load = useCallback(async () => {
    const request = ++generation.current;
    try {
      const next = await getTimeCapsule(db, id);
      if (request !== generation.current) return;
      if (next?.status === 'locked' && next.notificationEnabled) {
        next.notificationEnabled = await checkTimeCapsuleReminder(db, id) === 'enabled';
      }
      if (request !== generation.current) return;
      setCapsule(next);
      setLoadError(false);
    } catch {
      if (request === generation.current) setLoadError(true);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [db, id]);

  useTimeCapsuleRefresh(capsule?.status === 'locked' ? capsule.openAt : undefined, load);

  async function openCapsule() {
    const decision = await showAppDialog({
      title: '开启这枚时间胶囊？',
      message: '开启后会永久进入“已开启”，以后仍然可以反复阅读。',
      actions: [{ label: '稍后', value: 'cancel' }, { label: '现在开启', value: 'open', tone: 'primary' }],
    });
    if (decision !== 'open') return;
    try {
      if (!await openTimeCapsule(db, id)) {
        await load();
        await showAppDialog({ title: '还不能开启', message: '这枚胶囊还没有到约定时间。' });
        return;
      }
      await cancelTimeCapsuleNotification(id);
      await load();
    } catch {
      await showAppDialog({ title: '开启失败', message: '时间胶囊暂时无法开启，请稍后再试。' });
    }
  }

  async function removeCapsule() {
    const decision = await showAppDialog({
      title: '删除这枚时间胶囊？',
      message: '胶囊会移入回收站并保留 30 天。',
      actions: [{ label: '取消', value: 'cancel' }, { label: '移入回收站', value: 'delete', tone: 'danger' }],
    });
    if (decision !== 'delete') return;
    try {
      await deleteTimeCapsule(db, id);
      await cancelTimeCapsuleNotification(id);
      router.back();
    } catch {
      await showAppDialog({ title: '移入失败', message: '时间胶囊暂时无法移入回收站，请稍后再试。' });
    }
  }

  async function toggleReminder() {
    if (!capsule || capsule.status !== 'locked' || toggling.current) return;
    toggling.current = true;
    try {
      const success = await toggleTimeCapsuleNotification(db, capsule, !capsule.notificationEnabled);
      if (!success && Date.parse(capsule.openAt) > Date.now()) {
        const answer = await showAppDialog({ title: '到期提醒未开启', message: '请允许拾时发送通知，返回后重新开启提醒。胶囊仍会正常到期。',
          actions: [{ label: '取消', value: 'cancel' }, { label: '前往设置', value: 'settings', tone: 'primary' }] });
        if (answer === 'settings') await Linking.openSettings();
      }
    } catch {
      if (Date.parse(capsule.openAt) > Date.now()) {
        await showAppDialog({ title: '提醒设置失败', message: '请稍后再试。胶囊仍会正常到期。' });
      }
    } finally {
      await load();
      toggling.current = false;
    }
  }

  async function submitReply(content: string) {
    if (!content.trim()) return false;
    try {
      await createTimeCapsuleReply(db, id, content);
      await load();
      return true;
    } catch {
      await showAppDialog({ title: '回应没有保存', message: '请稍后再试。' });
      return false;
    }
  }

  async function removeReply(replyId: string) {
    const decision = await showAppDialog({
      title: '删除这条回应？',
      message: '删除后无法恢复，时间胶囊本身不会受到影响。',
      actions: [{ label: '取消', value: 'cancel' }, { label: '删除', value: 'delete', tone: 'danger' }],
    });
    if (decision !== 'delete') return;
    try {
      if (await deleteTimeCapsuleReply(db, id, replyId)) await load();
      else await showAppDialog({ title: '回应已经不存在', message: '页面将重新读取最新内容。' });
    } catch {
      await showAppDialog({ title: '删除失败', message: '回应没有被删除，请稍后再试。' });
    }
  }

  const stale = capsule !== null && capsule.id !== id;
  return {
    capsule: stale ? null : capsule, loading: loading || (stale && !loadError), loadError,
    reload: load, openCapsule, removeCapsule, toggleReminder, submitReply, removeReply,
  };
}
