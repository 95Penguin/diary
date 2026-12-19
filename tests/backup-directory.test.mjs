import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/utils/backup-directory.native.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const destination = 'content://tree/拾时备份-20261213-120000.zip';
const older = 'content://tree/拾时备份-20261113-120000.zip';
const recent = 'content://tree/拾时自动备份-20261212-120000.zip';
const chunkSize = 1024 * 1024;

function provider(failure) {
  const deleted = [];
  const closed = [];
  const chunks = [];
  const bytes = Buffer.alloc(2 * chunkSize + 7, 13);
  bytes[chunkSize] = 17;
  bytes[bytes.length - 1] = 19;

  class File {
    constructor(uri) { this.uri = uri; }
    get exists() { return true; }
    get size() {
      if (this.uri === 'source') return bytes.length;
      return failure === 'truncated' ? bytes.length - 1 : chunks.reduce((n, chunk) => n + chunk.length, 0);
    }
    open(mode) {
      const close = () => closed.push(this.uri);
      if (this.uri === 'source') {
        assert.equal(mode, 'read');
        let offset = 0;
        return { close, readBytes(length) {
          assert.ok(length > 0 && length <= chunkSize);
          const chunk = bytes.subarray(offset, offset + length);
          offset += length;
          return chunk;
        } };
      }
      assert.equal(mode, 'write');
      assert.equal(this.uri, destination);
      return { close, writeBytes(chunk) {
        if (failure === 'write' && chunks.length) throw new Error('write-interrupted');
        chunks.push(chunk);
      } };
    }
  }
  const modules = {
    'react-native': { Platform: { OS: 'android' } },
    'expo-file-system': { File, FileMode: { ReadOnly: 'read', WriteOnly: 'write' } },
    'expo-file-system/legacy': { StorageAccessFramework: {
      createFileAsync: async () => destination,
      readDirectoryAsync: async () => [older, recent, destination, 'content://tree/拾时备份-私人.zip'],
      deleteAsync: async (uri) => deleted.push(uri),
    } },
  };
  const api = {};
  vm.runInNewContext(compiled, { exports: api, require: (name) => modules[name], setTimeout });
  const save = (limit = 2) => api.saveBackupFileToDirectory('content://tree', 'source', '拾时备份-20261213-120000', limit);
  return { save, deleted, closed, chunks, bytes };
}

test('Android directory backup streams into the created document and rotates only dated archives', async () => {
  const files = provider();
  const result = await files.save();
  assert.equal(result.retained, 2);
  assert.deepEqual(Buffer.concat(files.chunks), files.bytes);
  assert.deepEqual(files.closed, [destination, 'source']);
  assert.deepEqual(files.deleted, [older]);
});

test('an incomplete backup can be retained without rotating older good copies', async () => {
  const files = provider();
  await files.save(Infinity);
  assert.deepEqual(files.deleted, []);
});

for (const failure of ['truncated', 'write']) {
  test('directory backup cleans up only its new document on ' + failure + ' failure', async () => {
    const files = provider(failure);
    await assert.rejects(files.save(), failure === 'truncated' ? /verification-failed/ : /write-interrupted/);
    assert.deepEqual(files.closed, [destination, 'source']);
    assert.deepEqual(files.deleted, [destination]);
  });
}
