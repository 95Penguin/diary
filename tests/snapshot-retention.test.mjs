import assert from 'node:assert/strict';
import test from 'node:test';
import { expiredSnapshots, snapshotKind } from '../src/utils/snapshot-retention.ts';

test('restoring the oldest snapshot cannot end up deleting its source or the new safety copy', () => {
  const files = [1, 2, 3, 4, 5].map((day) => ({
    name: `拾时恢复前快照-2026100${day}-120000-abcd.zip`, uri: String(day),
  }));
  files.push({ name: 'sleep-before-correction-123.json', uri: 'sleep' }, { name: 'other.zip', uri: 'other' });
  assert.equal(snapshotKind(files[5].name), 'sleep');
  assert.deepEqual(expiredSnapshots(files, '5', '1').map((f) => f.uri), ['2']);
  assert.deepEqual(expiredSnapshots(files, '1', null).map((f) => f.uri), ['3', '2']);
});
