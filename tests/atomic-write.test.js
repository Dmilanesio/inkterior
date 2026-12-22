'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const {
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} = require('node:fs/promises');

const {
  atomicWriteFile,
  readJSONFile,
  writeJSONFile,
  removeFileIfExists,
} = require('../desktop/document-store.js');

async function createTestDirectory(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'draftlight-atomic-write-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('atomicWriteFile replaces a target and returns its path and mtime', async (t) => {
  const directory = await createTestDirectory(t);
  const target = path.join(directory, 'document.txt');
  await writeFile(target, 'old contents', 'utf8');

  const result = await atomicWriteFile(target, 'new contents ✓\n');

  assert.strictEqual(result.path, target);
  assert.strictEqual(typeof result.mtimeMs, 'number');
  assert.ok(Number.isFinite(result.mtimeMs));
  assert.strictEqual(await readFile(target, 'utf8'), 'new contents ✓\n');
  assert.deepStrictEqual(await readdir(directory), ['document.txt']);
});

test('simulated pre-rename failure preserves exact target bytes and cleans temp files', async (t) => {
  const directory = await createTestDirectory(t);
  const target = path.join(directory, 'document.bin');
  const oldBytes = Buffer.from([0x4f, 0x4c, 0x44, 0x00, 0xff, 0x0d, 0x0a]);
  await writeFile(target, oldBytes);
  const entriesBefore = (await readdir(directory)).sort();

  await assert.rejects(
    atomicWriteFile(target, 'replacement contents', { failBeforeRename: true }),
    (error) => {
      assert.strictEqual(error.code, 'ERR_SIMULATED_BEFORE_RENAME');
      assert.match(error.message, /simulated failure before rename/i);
      return true;
    },
  );

  assert.deepStrictEqual(await readFile(target), oldBytes);
  assert.deepStrictEqual((await readdir(directory)).sort(), entriesBefore);
});

test('JSON files round trip, missing files return fallback, and removal ignores ENOENT', async (t) => {
  const directory = await createTestDirectory(t);
  const target = path.join(directory, 'document.json');
  const fallback = { missing: true };

  assert.strictEqual(await readJSONFile(target, fallback), fallback);

  const value = {
    title: 'Draftlight',
    count: 2,
    nested: { enabled: true },
    unicode: '✓',
  };
  const result = await writeJSONFile(target, value);

  assert.strictEqual(result.path, target);
  assert.strictEqual(
    await readFile(target, 'utf8'),
    `${JSON.stringify(value, null, 2)}\n`,
  );
  assert.deepStrictEqual(await readJSONFile(target), value);

  await removeFileIfExists(target);
  await removeFileIfExists(target);
  assert.strictEqual(await readJSONFile(target, fallback), fallback);
});
