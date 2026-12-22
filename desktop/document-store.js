'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {
  open,
  readFile,
  rename,
  stat,
  unlink,
} = require('node:fs/promises');

async function createTemporaryFile(directory, basename) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const tempPath = path.join(
      directory,
      `.${basename}.${process.pid}.${randomUUID()}.tmp`,
    );

    try {
      const handle = await open(tempPath, 'wx', 0o600);
      return { handle, tempPath };
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    }
  }

  throw new Error('Unable to create a unique temporary file');
}

async function atomicWriteFile(filePath, contents, options = {}) {
  const directory = path.dirname(filePath);
  const basename = path.basename(filePath);
  let handle = null;
  let tempPath = null;

  try {
    ({ handle, tempPath } = await createTemporaryFile(directory, basename));

    await handle.writeFile(contents, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;

    if (options.failBeforeRename === true) {
      const error = new Error('Simulated failure before rename in atomicWriteFile');
      error.code = 'ERR_SIMULATED_BEFORE_RENAME';
      throw error;
    }

    await rename(tempPath, filePath);
    tempPath = null;

    const targetStat = await stat(filePath);
    return { path: filePath, mtimeMs: targetStat.mtimeMs };
  } catch (error) {
    if (handle !== null) {
      try {
        await handle.close();
      } catch {
        // Preserve the original error.
      }
    }

    if (tempPath !== null) {
      try {
        await unlink(tempPath);
      } catch {
        // Preserve the original error; the temp path may already be gone.
      }
    }

    throw error;
  }
}

async function readJSONFile(filePath, fallback = null) {
  let contents;

  try {
    contents = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return fallback;
    }
    throw error;
  }

  return JSON.parse(contents);
}

async function writeJSONFile(filePath, value, options = {}) {
  const contents = `${JSON.stringify(value, null, 2)}\n`;
  return atomicWriteFile(filePath, contents, options);
}

async function removeFileIfExists(filePath) {
  try {
    await unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
}

module.exports = {
  atomicWriteFile,
  readJSONFile,
  writeJSONFile,
  removeFileIfExists,
};
