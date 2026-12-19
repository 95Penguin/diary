import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { SQLiteDatabase } from 'expo-sqlite';

import { getTimeCapsule, listTimeCapsules, setTimeCapsuleNotification, type TimeCapsule } from '@/database/time-capsule-repository';
import { recordAppError } from '@/utils/app-error-log';

const CHANNEL_ID = 'time-capsules';
const PREFIX = 'shishi-time-capsule-';
const identifierFor = (id: string) => PREFIX + id;
type Reminder = Pick<TimeCapsule, 'id' | 'openAt'>;
type ReminderState = 'enabled' | 'off' | 'permission' | 'failed';

// Startup sync, restore and manual switches must not race to replace the same alarm.
let pending: Promise<unknown> = Promise.resolve();
function serialize<T>(task: () => Promise<T>) {
  const result = pending.then(task);
  pending = result.catch(() => undefined);
  return result;
}

async function hasPermission(request: boolean) {
  if (Platform.OS === 'web') return false;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: '时间胶囊', importance: Notifications.AndroidImportance.DEFAULT,
    });
    const channel = await Notifications.getNotificationChannelAsync(CHANNEL_ID);
    if (channel?.importance === Notifications.AndroidImportance.NONE) return false;
  }
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  return request && current.canAskAgain !== false && (await Notifications.requestPermissionsAsync()).granted;
}

async function alarms() {
  const items = await Notifications.getAllScheduledNotificationsAsync();
  return new Map(items.filter(item => item.identifier.startsWith(PREFIX))
    .map(item => [item.identifier, item.content.data?.scheduledFor]));
}

async function schedule(capsule: Reminder, scheduled: Awaited<ReturnType<typeof alarms>>) {
  const identifier = identifierFor(capsule.id);
  const scheduledFor = Date.parse(capsule.openAt);
  if (!(scheduledFor > Date.now())) throw new Error('capsule-already-due');
  // Older versions used the same stable ID without storing the timestamp.
  if (scheduled.has(identifier)) {
    const previous = scheduled.get(identifier);
    if (previous == null || Number(previous) === scheduledFor) return;
    await Notifications.cancelScheduledNotificationAsync(identifier);
  }
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title: '一枚时间胶囊可以开启了', body: '来自过去的你正在等待。',
      data: { route: '/time-capsule', capsuleId: capsule.id, scheduledFor },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(scheduledFor),
      ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
    },
  });
}

async function enable(capsule: Reminder, request: boolean) {
  if (!(Date.parse(capsule.openAt) > Date.now())) throw new Error('capsule-already-due');
  if (!await hasPermission(request)) return false;
  await schedule(capsule, await alarms());
  return true;
}

export function scheduleTimeCapsuleNotification(capsule: Reminder): Promise<boolean> {
  return serialize(() => enable(capsule, true));
}

async function cancel(id: string) {
  if (Platform.OS !== 'web') await Notifications.cancelScheduledNotificationAsync(identifierFor(id));
}

// Deleting or opening the capsule has already succeeded, even if the native alarm is unavailable.
export function cancelTimeCapsuleNotification(id: string) {
  return serialize(() => cancel(id)).catch(error => recordAppError('time-capsule.cancel', error));
}

export function toggleTimeCapsuleNotification(db: SQLiteDatabase, capsule: Reminder, enabled: boolean) {
  return serialize(async () => {
    const current = await getTimeCapsule(db, capsule.id);
    if (current?.status !== 'locked') throw new Error('capsule-not-locked');
    if (enabled) {
      if (!await enable(current, true)) return false;
    } else {
      await cancel(capsule.id);
    }
    try {
      await setTimeCapsuleNotification(db, capsule.id, enabled);
    } catch (error) {
      if (enabled) await cancel(capsule.id).catch(() => undefined);
      throw error;
    }
    return true;
  });
}

// Only a deliberate switch-on may request permission. Keep the saved preference
// through a temporary permission loss, but report the actual state on this device.
export function checkTimeCapsuleReminder(db: SQLiteDatabase, id: string, restored = false): Promise<ReminderState> {
  return serialize(async (): Promise<ReminderState> => {
    const capsule = await getTimeCapsule(db, id);
    if (capsule?.status !== 'locked' || !capsule.notificationEnabled) return 'off';
    let result: ReminderState;
    try {
      if (await enable(capsule, false)) return 'enabled';
      result = 'permission';
    } catch (error) {
      if (Date.parse(capsule.openAt) <= Date.now()) return 'off';
      void recordAppError('time-capsule.reminder', error);
      result = 'failed';
    }
    if (restored) await setTimeCapsuleNotification(db, id, false);
    return result;
  });
}

export function syncTimeCapsuleNotifications(db: SQLiteDatabase) {
  return serialize(async () => {
    if (Platform.OS === 'web') return;
    const capsules = await listTimeCapsules(db);
    const scheduled = await alarms();
    const wanted = new Set(capsules.filter(item => item.status !== 'opened' && item.notificationEnabled)
      .map(item => identifierFor(item.id)));
    for (const identifier of scheduled.keys()) {
      if (!wanted.has(identifier)) {
        await Notifications.cancelScheduledNotificationAsync(identifier)
          .catch(error => recordAppError('time-capsule.cancel', error));
      }
    }
    const upcoming = capsules.filter(item => item.status === 'locked' && item.notificationEnabled);
    if (!upcoming.length || !await hasPermission(false)) return;
    for (const capsule of upcoming) {
      if (Date.parse(capsule.openAt) <= Date.now()) continue;
      try {
        await schedule(capsule, scheduled);
      } catch (error) {
        // A single rejected reminder must not block later ones.
        void recordAppError('time-capsule.schedule', error);
      }
    }
  });
}
