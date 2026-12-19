import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

import { migrateDatabase } from '../src/database/migrate.ts';
import * as capsules from '../src/database/time-capsule-repository.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

function load(file, mocks, globals = {}) {
  const source = readFileSync(new URL('../src/' + file + '.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const api = {};
  vm.runInNewContext(compiled, { exports: api, require: name => mocks[name], ...globals });
  return api;
}

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const state = { permission: true, channel: 3, requests: 0, schedules: 0, fail: null, errors: [] };
  const alarms = new Map();
  const notifications = {
    AndroidImportance: { DEFAULT: 3, NONE: 0 },
    SchedulableTriggerInputTypes: { DATE: 'date' },
    setNotificationChannelAsync: async () => undefined,
    getNotificationChannelAsync: async () => ({ importance: state.channel }),
    getPermissionsAsync: async () => ({ granted: state.permission, canAskAgain: true }),
    requestPermissionsAsync: async () => { state.requests++; return { granted: state.permission }; },
    getAllScheduledNotificationsAsync: async () => [...alarms.values()],
    cancelScheduledNotificationAsync: async id => { alarms.delete(id); },
    scheduleNotificationAsync: async alarm => {
      state.schedules++;
      if (alarm.content.data.capsuleId === state.fail) throw new Error('native-schedule-failed');
      alarms.set(alarm.identifier, alarm);
      return alarm.identifier;
    },
  };
  const api = load('utils/time-capsule-notifications', {
    'react-native': { Platform: { OS: 'android' } },
    'expo-notifications': notifications,
    '@/database/time-capsule-repository': capsules,
    '@/utils/app-error-log': { recordAppError: async context => { state.errors.push(context); } },
  });
  async function create(minutes, notificationEnabled = true) {
    const openAt = new Date(Date.now() + minutes * 60_000).toISOString();
    const id = await capsules.createTimeCapsule(db, {
      title: '隐私标题', content: '隐私内容', openAt, notificationEnabled,
    }, new Date(Date.now() - 86_400_000));
    return { id, openAt };
  }
  return { db, state, api, alarms, create };
}

test('restore immediately repairs a missing alarm once, concurrent startup and detail sync do not duplicate it', async t => {
  const { db, state, api, alarms, create } = await setup(t);
  const capsule = await create(30);
  assert.equal(await api.scheduleTimeCapsuleNotification(capsule), true);
  const alarm = [...alarms.values()][0];
  assert.equal(alarm.trigger.date.toISOString(), capsule.openAt);
  assert.equal(alarm.content.data.capsuleId, capsule.id);
  assert.doesNotMatch(JSON.stringify(alarm), /隐私/);
  await capsules.deleteTimeCapsule(db, capsule.id);
  await api.cancelTimeCapsuleNotification(capsule.id);
  assert.equal(alarms.size, 0);
  assert.equal(await capsules.restoreTimeCapsule(db, capsule.id), true);
  const [restored, , checked] = await Promise.all([
    api.checkTimeCapsuleReminder(db, capsule.id, true),
    api.syncTimeCapsuleNotifications(db),
    api.checkTimeCapsuleReminder(db, capsule.id),
  ]);
  assert.equal(restored, 'enabled');
  assert.equal(checked, 'enabled');
  assert.equal(state.schedules, 2);
  assert.equal(alarms.size, 1);
  assert.equal(await api.toggleTimeCapsuleNotification(db, capsule, false), true);
  assert.equal(alarms.size, 0);
  assert.equal((await capsules.getTimeCapsule(db, capsule.id)).notificationEnabled, false);
});

test('only a deliberate action can prompt, and the disabled Android channel cannot report success', async t => {
  const { db, state, api, alarms, create } = await setup(t);
  const capsule = await create(30);
  state.permission = false;
  await api.syncTimeCapsuleNotifications(db);
  assert.equal(await api.checkTimeCapsuleReminder(db, capsule.id), 'permission');
  assert.equal((await capsules.getTimeCapsule(db, capsule.id)).notificationEnabled, true);
  assert.equal(state.requests, 0);
  assert.equal(await api.toggleTimeCapsuleNotification(db, capsule, true), false);
  assert.equal(state.requests, 1);
  state.permission = true;
  state.channel = 0;
  assert.equal(await api.scheduleTimeCapsuleNotification(capsule), false);
  await capsules.deleteTimeCapsule(db, capsule.id);
  await capsules.restoreTimeCapsule(db, capsule.id);
  assert.equal(await api.checkTimeCapsuleReminder(db, capsule.id, true), 'permission');
  assert.equal((await capsules.getTimeCapsule(db, capsule.id)).notificationEnabled, false);
  assert.equal(alarms.size, 0);
  state.channel = 3;
  assert.equal(await api.toggleTimeCapsuleNotification(db, capsule, true), true);
  assert.equal(alarms.size, 1);
});

test('startup skips expired or disabled reminders, repairs later alarms after errors, and leaves backup alarms alone', async t => {
  const { db, state, api, alarms, create } = await setup(t);
  const expired = await create(-1);
  const disabled = await create(5, false);
  const first = await create(10);
  const second = await create(15);
  alarms.set('backup', { identifier: 'backup', content: {} });
  state.fail = first.id;
  await assert.rejects(api.scheduleTimeCapsuleNotification(first), /native-schedule-failed/);
  await assert.rejects(api.scheduleTimeCapsuleNotification(expired), /already-due/);
  await api.syncTimeCapsuleNotifications(db);
  assert.equal(await api.checkTimeCapsuleReminder(db, disabled.id, true), 'off');
  assert.equal(await api.checkTimeCapsuleReminder(db, expired.id, true), 'off');
  assert.equal(await api.checkTimeCapsuleReminder(db, first.id, true), 'failed');
  assert.equal((await capsules.getTimeCapsule(db, first.id)).notificationEnabled, false);
  assert.deepEqual([...alarms.keys()], ['backup', 'shishi-time-capsule-' + second.id]);
  await capsules.deleteTimeCapsule(db, second.id);
  await api.syncTimeCapsuleNotifications(db);
  assert.deepEqual([...alarms.keys()], ['backup']);
});

test('a focused capsule refreshes precisely at its deadline and on resume, without opening or polling', () => {
  let now = 0;
  let timer;
  let onChange;
  const cleanups = [];
  const calls = [];
  const { useTimeCapsuleRefresh } = load('hooks/use-time-capsule-refresh', {
    react: { useCallback: callback => callback },
    'expo-router': { useFocusEffect: effect => cleanups.push(effect()) },
    'react-native': { AppState: { addEventListener: (_, callback) => {
      onChange = callback;
      return { remove() { onChange = null; } };
    } } },
  }, {
    Date: { parse: Date.parse, now: () => now },
    setTimeout: (callback, delay) => { timer = { callback, delay }; return timer; },
    clearTimeout: () => { timer = null; },
  });
  const due = 86_400_000 * 365;
  useTimeCapsuleRefresh(new Date(due).toISOString(), async () => calls.push(now));
  assert.ok(timer.delay > 0 && timer.delay <= 2_147_483_647);
  onChange('background');
  assert.equal(timer, null);
  now = due - 125;
  onChange('active');
  assert.equal(timer.delay, 125);
  now = due;
  timer.callback();
  assert.deepEqual(calls, [0, due - 125, due]);
  onChange('background');
  now += 60_000;
  onChange('active');
  assert.equal(timer, null);
  assert.equal(calls.at(-1), now);
  cleanups.forEach(cleanup => cleanup?.());
  assert.equal(onChange, null);
});
