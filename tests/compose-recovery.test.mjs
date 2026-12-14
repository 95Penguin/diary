import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as privacy from '../src/utils/location-privacy.ts';

const source = readFileSync(new URL('../src/hooks/use-compose-recovery.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

// Exercise the production save queue with controlled writes, AppState and timer.
function mount(saveDraft, edit = false) {
  const state = {
    content: '文字', locationName: '30.00000, 120.00000', latitude: 30, longitude: 120,
    locationCoordinateChanged: true, locationAddress: '街道', tags: [], mood: null, weather: null,
    occurredAt: '2026-01-01T00:00:00.000Z', images: [],
  };
  let timer, background, status;
  const cleanups = [];
  const mocks = {
    react: {
      useRef: (current) => ({ current }), useCallback: (callback) => callback,
      useEffect: (effect) => cleanups.push(effect()), useState: (initial) => [initial, (next) => { status = next; }],
    },
    'react-native': { AppState: { addEventListener: (_, callback) => { background = callback; return { remove() {} }; } } },
    'expo-sqlite': { useSQLiteContext: () => ({}) },
    '@/database/draft-repository': { createDraftId: () => 'new', saveDraft },
    '@/database/edit-recovery': { writeEditState: (_, id, snapshot) => saveDraft(id, snapshot) },
    '@/utils/app-error-log': { recordAppError() {} },
    '@/utils/location-privacy': privacy,
  };
  const api = {};
  vm.runInNewContext(compiled, {
    exports: api, require: (name) => mocks[name],
    setTimeout: (callback) => { timer = callback; return 1; }, clearTimeout: () => { timer = null; },
  });
  const recovery = api.useComposeRecovery(edit ? 'existing' : undefined, undefined, true, state, true, 'ask');
  return { ...recovery, status: () => status, trigger: () => timer?.(), background: () => background('background'),
    leave: () => cleanups.forEach((fn) => fn?.()) };
}

test('failed background save also blocks a simultaneous exit, then retries the same draft', async () => {
  const writes = [];
  const hook = mount(async (_, draft) => {
    writes.push(draft);
    if (writes.length === 1) throw new Error('disk full');
  });
  hook.background();
  await assert.rejects(hook.flush(), /disk full/);
  assert.equal(hook.status(), 'error');
  await hook.flush();
  assert.equal(hook.status(), 'saved');
  assert.deepEqual(writes.map((draft) => draft.id), ['new', 'new']);
  assert.equal(writes[1].latitude, null);
  assert.equal(writes[1].locationName, null);
});

test('publication waits for pending writes and unmount cannot recreate a published draft', async () => {
  let release;
  let writes = 0;
  const hook = mount(async () => { writes++; await new Promise((resolve) => { release = resolve; }); });
  hook.trigger();
  await Promise.resolve();
  const publishing = hook.pause();
  hook.background();
  release();
  assert.equal(await publishing, 'new');
  hook.leave();
  assert.equal(writes, 1);
});

test('edit recovery suppresses unconfirmed coordinates and street address', async () => {
  let stored;
  const hook = mount(async (_, state) => { stored = state; }, true);
  await hook.flush();
  assert.equal(stored.locationAddress, '');
  assert.equal(stored.locationName, '');
  assert.equal(stored.latitude, null);
  assert.equal(stored.longitude, null);
  assert.equal(stored.content, '文字');
});
