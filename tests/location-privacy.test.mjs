import assert from 'node:assert/strict';
import test from 'node:test';
import { applyLocationPrivacy, privateLocationLabel } from '../src/utils/location-privacy.ts';

test('a fallback label cannot reintroduce coordinates removed or rounded at save time', () => {
  const name = '-30.12345, 120.98765';
  assert.equal(privateLocationLabel(name, -30.12345, 120.98765, 'nameOnly'), '');
  assert.equal(privateLocationLabel(name, -30.12345, 120.98765, 'approximate'), '-30.12, 120.99');
  assert.equal(privateLocationLabel(name, -30.12345, 120.98765, 'precise'), name);
  assert.equal(privateLocationLabel('南门', -30.12345, 120.98765, 'nameOnly'), '南门');
});

test('location privacy preserves, approximates or removes coordinates consistently', () => {
  assert.deepEqual(applyLocationPrivacy(39.96234, 116.35876, 'precise'), {
    latitude: 39.96234, longitude: 116.35876,
  });
  assert.deepEqual(applyLocationPrivacy(39.96234, 116.35876, 'approximate'), {
    latitude: 39.96, longitude: 116.36,
  });
  assert.deepEqual(applyLocationPrivacy(39.96234, 116.35876, 'nameOnly'), {
    latitude: null, longitude: null,
  });
});

test('ask mode applies the explicit per-operation choice and handles missing coordinates', () => {
  assert.deepEqual(applyLocationPrivacy(39.96234, 116.35876, 'ask', 'approximate'), {
    latitude: 39.96, longitude: 116.36,
  });
  assert.deepEqual(applyLocationPrivacy(null, 116.35, 'precise'), {
    latitude: null, longitude: null,
  });
});
