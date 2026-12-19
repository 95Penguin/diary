import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { strToU8, zipSync, unzipSync } from 'fflate';
import ts from 'typescript';

const source = readFileSync(new URL('../src/utils/backup-directory.native.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const tree = 'content://com.android.externalstorage.documents/tree/primary%3Abackup';
const child = name => tree + '/document/' + encodeURIComponent('primary:backup/' + name);
const destination = child('拾时备份-20261213-120000.zip');
const older = child('拾时备份-20261113-120000.zip');
const recent = child('拾时自动备份-20261212-120000.zip');
const chunkSize = 1024 * 1024;
const sample = Buffer.alloc(2 * chunkSize + 7, 13);
sample[chunkSize] = 17;
sample[sample.length - 1] = 19;

function provider(failure, bytes = sample) {
  const deleted = [], closed = [], writes = [], progress = [];
  const chunks = [];
  const stored = () => Buffer.concat(chunks);
  let verified = false;
  class File {
    constructor(uri) { this.uri = uri; }
    get exists() { return true; }
    get size() {
      if (this.uri === 'source') return bytes.length;
      if (failure === 'existing') return 42;
      return failure === 'unknown-size' ? 0 : chunks.reduce((n, chunk) => n + chunk.length, 0);
    }
    open(mode) {
      if (this.uri !== 'source') throw Error('FileSystemFileHandle.writeBytes: Bad file descriptor');
      assert.equal(mode, 'read');
      let offset = 0;
      return {
        close: () => closed.push(this.uri),
        readBytes(length) {
          assert.ok(length > 0 && length <= chunkSize);
          if (failure === 'read' && offset) return Buffer.alloc(0);
          const chunk = bytes.subarray(offset, offset + length);
          offset += length;
          return chunk;
        },
      };
    }
    write(chunk, { append }) {
      assert.equal(this.uri, destination);
      assert.equal(append, writes.length !== 0);
      writes.push(chunk.length);
      if (failure === 'write' && append) throw Error('write-interrupted');
      if (failure === 'truncated') chunks.length = 0;
      const copy = Buffer.from(chunk);
      if (failure === 'corrupt') copy[0] ^= 1;
      chunks.push(copy);
    }
    delete() { deleted.push(this.uri); }
  }
  class Directory {
    constructor(uri) { this.uri = uri; }
    createFile(name, type) {
      assert.equal(this.uri, tree);
      assert.equal(type, 'application/zip');
      assert.equal(child(name), destination);
      if (failure === 'permission') throw Error('no-access');
      return new File(destination);
    }
    list() {
      assert.ok(verified);
      return [new File(older), new File(recent), new File(destination), new File(child('拾时备份-私人.zip')),
        new File(child('拾时手动备份-20240101-000000.zip')),
        new Directory(child('拾时备份-20250101-000000.zip'))];
    }
  }
  const modules = {
    'react-native': { Platform: { OS: 'android' } },
    'expo-file-system': { Directory, File, FileMode: { ReadOnly: 'read' } },
    'expo-file-system/legacy': {
      async getInfoAsync(uri, options) {
        assert.equal(options.md5, true);
        const data = uri === 'source' ? bytes : stored();
        if (uri === destination) verified = true;
        if (uri === destination && failure === 'unreadable') return { exists: false };
        return { exists: true, isDirectory: false, size: uri === 'source' ? data.length : 0,
          md5: createHash('md5').update(data).digest('hex') };
      },
    },
  };
  const api = {};
  vm.runInNewContext(compiled, { exports: api, require: name => modules[name], setTimeout });
  const save = (limit = 2) => api.saveBackupFileToDirectory(tree, 'source', '拾时备份-20261213-120000', limit,
    (written, size) => progress.push([written, size]));
  return { save, deleted, closed, writes, progress, stored };
}

test('Android writes in bounded chunks without opening a document handle and rotates only verified files', async () => {
  const files = provider();
  const result = await files.save();
  assert.equal(result.retained, 2);
  assert.deepEqual(files.stored(), sample);
  assert.deepEqual(files.closed, ['source']);
  assert.deepEqual(files.writes, [chunkSize, chunkSize, 7]);
  assert.deepEqual(files.progress.at(-1), [sample.length, sample.length]);
  assert.deepEqual(files.deleted, [older]);
});

test('a one-off ZIP with 1010 media files survives a round trip when the provider reports no length', async () => {
  const content = { 'journal.json': strToU8(JSON.stringify({ entries: 5126, followUps: 410 })) };
  for (let i = 0; i < 1010; i++) content['media/' + i + '.jpg'] = Buffer.alloc(2400, i % 256);
  const files = provider('unknown-size', Buffer.from(zipSync(content, { level: 0 })));
  await files.save(Infinity);
  const extracted = unzipSync(files.stored());
  assert.equal(Object.keys(extracted).length, 1011);
  for (const [name, data] of Object.entries(content)) assert.deepEqual(Buffer.from(extracted[name]), Buffer.from(data));
  assert.deepEqual(files.deleted, []);
});

test('a provider returning an existing nonempty file cannot cause an overwrite or deletion', async () => {
  const files = provider('existing');
  await assert.rejects(files.save(), /target-exists/);
  assert.deepEqual(files.deleted, []);
  assert.deepEqual(files.writes, []);
});

for (const [failure, message] of [
  ['truncated', /verification-failed/], ['corrupt', /verification-failed/], ['unreadable', /verification-failed/],
  ['read', /read-failed/], ['write', /write-interrupted/], ['permission', /no-access/],
]) {
  test('Android backup keeps previous archives safe on ' + failure, async () => {
    const files = provider(failure);
    await assert.rejects(files.save(), message);
    assert.deepEqual(files.closed, failure === 'permission' ? [] : ['source']);
    assert.deepEqual(files.deleted, failure === 'permission' ? [] : [destination]);
  });
}
