import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { installTrainLoraIntoComfy, TRAIN_OUTPUT_OUTSIDE_MESSAGE } from './train-install';

let workDir: string;
let previousRoot: string | undefined;
let previousDataDir: string | undefined;
let previousOutputDirs: string | undefined;
/** lora-output in the test's data folder: where LoRA output may be installed from. */
let outDir: string;

before(() => {
  previousRoot = process.env.COMFYUI_ROOT;
  previousDataDir = process.env.PROMPT_DATA_DIR;
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lora-train-install-test-'));
  // Its own empty data folder: a ComfyUI saved or detected in this machine's real one (the
  // install store) would otherwise count as COMFYUI_ROOT being set (hardening H4).
  process.env.PROMPT_DATA_DIR = path.join(workDir, 'data');
  outDir = path.join(workDir, 'data', 'lora-output');
  fs.mkdirSync(outDir, { recursive: true });
  previousOutputDirs = process.env.TRAINER_OUTPUT_DIRS;
  delete process.env.TRAINER_OUTPUT_DIRS;
});

after(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
  if (previousRoot === undefined) {
    delete process.env.COMFYUI_ROOT;
  } else {
    process.env.COMFYUI_ROOT = previousRoot;
  }
  if (previousOutputDirs === undefined) {
    delete process.env.TRAINER_OUTPUT_DIRS;
  } else {
    process.env.TRAINER_OUTPUT_DIRS = previousOutputDirs;
  }
  if (previousDataDir === undefined) {
    delete process.env.PROMPT_DATA_DIR;
  } else {
    process.env.PROMPT_DATA_DIR = previousDataDir;
  }
});

afterEach(() => {
  delete process.env.COMFYUI_ROOT;
});

describe('lora-train-install', () => {
  describe('installTrainLoraIntoComfy', () => {
    it('reports not-installed when the source .safetensors does not exist on disk', () => {
      const result = installTrainLoraIntoComfy(path.join(outDir, 'missing-output.safetensors'));
      assert.equal(result.installed, false);
      assert.equal(result.filename, 'missing-output.safetensors');
      assert.match(result.skippedReason ?? '', /not found on disk/);
    });

    it('reports not-installed when COMFYUI_ROOT is not set', () => {
      const source = path.join(outDir, 'job1.safetensors');
      fs.writeFileSync(source, 'weights');
      const result = installTrainLoraIntoComfy(source);
      assert.equal(result.installed, false);
      assert.equal(result.filename, 'job1.safetensors');
      assert.equal(result.sourcePath, source);
      assert.match(result.skippedReason ?? '', /COMFYUI_ROOT is not set/);
    });

    it('reports not-installed when COMFYUI_ROOT does not exist / is not writable', () => {
      const source = path.join(outDir, 'job2.safetensors');
      fs.writeFileSync(source, 'weights');
      process.env.COMFYUI_ROOT = path.join(workDir, 'does-not-exist-root');
      const result = installTrainLoraIntoComfy(source);
      assert.equal(result.installed, false);
      assert.match(result.skippedReason ?? '', /Cannot write under/);
    });

    it('copies only .safetensors files, whatever path a request names', () => {
      // In lora-output, so only the extension refuses it.
      const source = path.join(outDir, 'notes.txt');
      fs.writeFileSync(source, 'not weights');
      const root = path.join(workDir, 'comfy-root-txt');
      fs.mkdirSync(root, { recursive: true });
      process.env.COMFYUI_ROOT = root;
      const result = installTrainLoraIntoComfy(source);
      assert.equal(result.installed, false);
      assert.equal(fs.existsSync(path.join(root, 'models', 'loras', 'notes.txt')), false);
    });

    it('copies the source file into COMFYUI_ROOT/models/loras', () => {
      const source = path.join(outDir, 'job3.safetensors');
      fs.writeFileSync(source, 'real-weights');
      const root = path.join(workDir, 'comfy-root-1');
      fs.mkdirSync(root, { recursive: true });
      process.env.COMFYUI_ROOT = root;

      const result = installTrainLoraIntoComfy(source);
      assert.equal(result.installed, true);
      assert.equal(result.filename, 'job3.safetensors');
      assert.equal(result.sourcePath, source);
      const expectedDest = path.join(root, 'models', 'loras', 'job3.safetensors');
      assert.equal(result.destPath, expectedDest);
      assert.equal(fs.readFileSync(expectedDest, 'utf8'), 'real-weights');
      // Source file is untouched (copy, not move).
      assert.ok(fs.existsSync(source));
    });

    it('resolves a directory outputPath by picking the first *.safetensors file inside it (sorted)', () => {
      const jobDir = path.join(outDir, 'job4-dir');
      fs.mkdirSync(jobDir, { recursive: true });
      fs.writeFileSync(path.join(jobDir, 'b-weights.safetensors'), 'b');
      fs.writeFileSync(path.join(jobDir, 'a-weights.safetensors'), 'a');
      const root = path.join(workDir, 'comfy-root-2');
      fs.mkdirSync(root, { recursive: true });
      process.env.COMFYUI_ROOT = root;

      const result = installTrainLoraIntoComfy(jobDir);
      assert.equal(result.installed, true);
      assert.equal(result.filename, 'a-weights.safetensors');
    });

    it('resolves an extension-less outputPath by appending .safetensors', () => {
      const source = path.join(outDir, 'job5.safetensors');
      fs.writeFileSync(source, 'weights');
      const root = path.join(workDir, 'comfy-root-3');
      fs.mkdirSync(root, { recursive: true });
      process.env.COMFYUI_ROOT = root;

      const result = installTrainLoraIntoComfy(path.join(outDir, 'job5'));
      assert.equal(result.installed, true);
      assert.equal(result.filename, 'job5.safetensors');
    });

    it('resolves a stem-prefixed sibling file when the exact name has no extension match', () => {
      const source = path.join(outDir, 'job6-final.safetensors');
      fs.writeFileSync(source, 'weights');
      const root = path.join(workDir, 'comfy-root-4');
      fs.mkdirSync(root, { recursive: true });
      process.env.COMFYUI_ROOT = root;

      const result = installTrainLoraIntoComfy(path.join(outDir, 'job6'));
      assert.equal(result.installed, true);
      assert.equal(result.filename, 'job6-final.safetensors');
    });

    it('treats an already-installed identical source/dest path as installed without copying', () => {
      const root = path.join(workDir, 'comfy-root-5');
      const lorasDir = path.join(root, 'models', 'loras');
      fs.mkdirSync(lorasDir, { recursive: true });
      const existing = path.join(lorasDir, 'already-there.safetensors');
      fs.writeFileSync(existing, 'weights');
      process.env.COMFYUI_ROOT = root;

      const result = installTrainLoraIntoComfy(existing);
      assert.equal(result.installed, true);
      assert.equal(result.destPath, existing);
      assert.equal(result.sourcePath, existing);
    });

    it('falls back to a generic "lora.safetensors" filename when outputPath is blank and the file is missing', () => {
      const result = installTrainLoraIntoComfy('   ');
      assert.equal(result.installed, false);
      assert.equal(result.filename, 'lora.safetensors');
    });
  });

  describe('where a LoRA may be installed from, and never over another', () => {
    function comfyRoot(name: string): string {
      const root = path.join(workDir, name);
      fs.mkdirSync(path.join(root, 'models', 'loras'), { recursive: true });
      process.env.COMFYUI_ROOT = root;
      return root;
    }

    it('refuses a .safetensors file outside lora-output, and copies nothing', () => {
      const root = comfyRoot('comfy-outside');
      const source = path.join(workDir, 'elsewhere.safetensors');
      fs.writeFileSync(source, 'weights');
      const result = installTrainLoraIntoComfy(source);
      assert.equal(result.installed, false);
      assert.equal(result.refused, 'outside-output-folders');
      assert.equal(result.skippedReason, TRAIN_OUTPUT_OUTSIDE_MESSAGE);
      assert.equal(fs.existsSync(path.join(root, 'models', 'loras', 'elsewhere.safetensors')), false);
    });

    it('refuses a path that climbs out of lora-output', () => {
      comfyRoot('comfy-climb');
      fs.writeFileSync(path.join(workDir, 'climb.safetensors'), 'weights');
      const result = installTrainLoraIntoComfy('../../climb.safetensors');
      assert.equal(result.refused, 'outside-output-folders');
    });

    it('refuses a link inside lora-output that points outside it', () => {
      const root = comfyRoot('comfy-link');
      const target = path.join(workDir, 'linked-target.safetensors');
      fs.writeFileSync(target, 'weights');
      fs.symlinkSync(target, path.join(outDir, 'linked.safetensors'));
      const result = installTrainLoraIntoComfy(path.join(outDir, 'linked.safetensors'));
      assert.equal(result.refused, 'outside-output-folders');
      assert.equal(fs.existsSync(path.join(root, 'models', 'loras', 'linked.safetensors')), false);
    });

    it('installs from a folder listed in TRAINER_OUTPUT_DIRS', () => {
      const root = comfyRoot('comfy-allowed');
      const trainerOut = path.join(workDir, 'webhook-trainer-out');
      fs.mkdirSync(trainerOut, { recursive: true });
      fs.writeFileSync(path.join(trainerOut, 'hooked.safetensors'), 'weights');
      process.env.TRAINER_OUTPUT_DIRS = ['relative/ignored', trainerOut].join(path.delimiter);
      try {
        const result = installTrainLoraIntoComfy(path.join(trainerOut, 'hooked.safetensors'));
        assert.equal(result.installed, true);
        assert.ok(fs.existsSync(path.join(root, 'models', 'loras', 'hooked.safetensors')));
      } finally {
        delete process.env.TRAINER_OUTPUT_DIRS;
      }
    });

    it('never replaces a different LoRA with the same name', () => {
      const root = comfyRoot('comfy-overwrite');
      const installed = path.join(root, 'models', 'loras', 'same-name.safetensors');
      fs.writeFileSync(installed, 'the one already installed');
      fs.writeFileSync(path.join(outDir, 'same-name.safetensors'), 'new weights');
      const result = installTrainLoraIntoComfy(path.join(outDir, 'same-name.safetensors'));
      assert.equal(result.installed, false);
      assert.equal(result.refused, 'would-overwrite');
      assert.match(result.skippedReason ?? '', /already in ComfyUI's models\/loras/);
      assert.equal(fs.readFileSync(installed, 'utf8'), 'the one already installed');
    });

    it('counts the same bytes already installed as installed (completing twice)', () => {
      const root = comfyRoot('comfy-twice');
      fs.writeFileSync(path.join(root, 'models', 'loras', 'twice.safetensors'), 'weights');
      fs.writeFileSync(path.join(outDir, 'twice.safetensors'), 'weights');
      const result = installTrainLoraIntoComfy(path.join(outDir, 'twice.safetensors'));
      assert.equal(result.installed, true);
      assert.equal(result.refused, undefined);
    });
  });
});
