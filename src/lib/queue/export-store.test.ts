import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';
import {
  assertSafeQueueExportDir,
  QUEUE_EXPORT_OUTSIDE_DATA_MESSAGE,
  resolveQueueExportDir,
  toPublicQueueExportConfig,
  writeStoredQueueExportConfig,
} from './export-store';

describe('assertSafeQueueExportDir', () => {
  it('accepts an absolute non-system path', () => {
    const resolved = assertSafeQueueExportDir('/var/lib/prompt-studio/queue-export');
    assert.equal(resolved, '/var/lib/prompt-studio/queue-export');
  });

  it('rejects relative paths', () => {
    assert.throws(() => assertSafeQueueExportDir('tmp/export'), /absolute/);
  });

  it('rejects system prefixes', () => {
    assert.throws(() => assertSafeQueueExportDir('/etc/passwd-adjacent'), /system path/);
  });
});

describe('resolveQueueExportDir', () => {
  it('prefers COMFYUI_QUEUE_EXPORT_DIR over the overlay', () => {
    const previous = process.env.COMFYUI_QUEUE_EXPORT_DIR;
    process.env.COMFYUI_QUEUE_EXPORT_DIR = '/tmp/env-export';
    try {
      assert.equal(
        resolveQueueExportDir({ enabled: true, dir: '/tmp/overlay-export' }),
        '/tmp/env-export'
      );
    } finally {
      if (previous === undefined) {
        delete process.env.COMFYUI_QUEUE_EXPORT_DIR;
      } else {
        process.env.COMFYUI_QUEUE_EXPORT_DIR = previous;
      }
    }
  });

  it('stays off when the overlay is disabled', () => {
    const previous = process.env.COMFYUI_QUEUE_EXPORT_DIR;
    delete process.env.COMFYUI_QUEUE_EXPORT_DIR;
    try {
      assert.equal(
        resolveQueueExportDir({ enabled: false, dir: '/tmp/overlay-export' }),
        null
      );
    } finally {
      if (previous !== undefined) {
        process.env.COMFYUI_QUEUE_EXPORT_DIR = previous;
      }
    }
  });
});

describe('a Settings export folder stays inside the data folder', () => {
  const saved = {
    data: process.env.PROMPT_DATA_DIR,
    env: process.env.COMFYUI_QUEUE_EXPORT_DIR,
  };
  let root = '';
  let dataDir = '';
  beforeEach(() => {
    closeStudioDb();
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cps-queue-export-')));
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    process.env.PROMPT_DATA_DIR = dataDir;
    delete process.env.COMFYUI_QUEUE_EXPORT_DIR;
  });
  afterEach(() => {
    closeStudioDb();
    if (saved.data === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = saved.data;
    if (saved.env === undefined) delete process.env.COMFYUI_QUEUE_EXPORT_DIR;
    else process.env.COMFYUI_QUEUE_EXPORT_DIR = saved.env;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('uses a folder inside the data folder', () => {
    const inside = path.join(dataDir, 'queue-export');
    assert.equal(resolveQueueExportDir({ enabled: true, dir: inside }), inside);
    const result = writeStoredQueueExportConfig({ enabled: true, dir: inside });
    assert.equal(result.config.dir, inside);
  });

  it('refuses to save a folder outside the data folder, or one that climbs out of it', () => {
    for (const dir of [
      path.join(root, 'elsewhere'),
      `${dataDir}/../elsewhere`,
      dataDir,
      `${dataDir}-sibling/x`,
    ]) {
      assert.throws(
        () => writeStoredQueueExportConfig({ enabled: true, dir }),
        error => error instanceof Error && error.message === QUEUE_EXPORT_OUTSIDE_DATA_MESSAGE,
        dir
      );
    }
  });

  it('refuses a link inside the data folder that points outside it', () => {
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(dataDir, 'link'));
    assert.throws(
      () => resolveQueueExportDir({ enabled: true, dir: path.join(dataDir, 'link', 'q') }),
      /inside the data folder/
    );
  });

  it('an outside folder saved by an earlier version is not used, and Settings says why', () => {
    const stored = { enabled: true, dir: path.join(root, 'old-export') };
    assert.throws(() => resolveQueueExportDir(stored), /COMFYUI_QUEUE_EXPORT_DIR/);
    const config = toPublicQueueExportConfig(stored, true);
    assert.equal(config.enabled, false);
    assert.equal(config.dir, stored.dir);
    assert.equal(config.refused, QUEUE_EXPORT_OUTSIDE_DATA_MESSAGE);
  });

  it('COMFYUI_QUEUE_EXPORT_DIR on the server may point anywhere', () => {
    process.env.COMFYUI_QUEUE_EXPORT_DIR = path.join(root, 'server-export');
    assert.equal(
      resolveQueueExportDir({ enabled: true, dir: path.join(root, 'ignored') }),
      path.join(root, 'server-export')
    );
  });
});
