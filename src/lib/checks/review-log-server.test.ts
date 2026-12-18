import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { appendReviewLogLine, reviewLogPath } from './review-log-server';
import { parseReviewLog } from './review-set';

describe('the review log (#111): off unless CASTCUT_REVIEW_LOG names a file', () => {
  it('only an absolute path turns it on', () => {
    assert.equal(reviewLogPath({}), null);
    assert.equal(reviewLogPath({ CASTCUT_REVIEW_LOG: '  ' }), null);
    assert.equal(reviewLogPath({ CASTCUT_REVIEW_LOG: 'relative/log.jsonl' }), null);
    assert.equal(reviewLogPath({ CASTCUT_REVIEW_LOG: '/tmp/x/log.jsonl' }), '/tmp/x/log.jsonl');
  });

  it('appends one line per take, read back by the set builder; a failed write never throws', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-review-log-'));
    try {
      const file = path.join(dir, 'nested', 'review-log.jsonl');
      assert.ok(appendReviewLogLine(file, { at: 1, sceneId: 's1', promptId: 'p1', adult: 'passed' }));
      assert.ok(appendReviewLogLine(file, { at: 2, sceneId: 's2', promptId: 'p2', adult: 'none' }));
      assert.deepEqual(
        parseReviewLog(fs.readFileSync(file, 'utf8')).map(line => line.promptId),
        ['p1', 'p2']
      );
      const warn = console.warn;
      console.warn = () => undefined;
      try {
        // A folder where the file should be: not written, said, no throw.
        assert.equal(appendReviewLogLine(dir, { at: 3, sceneId: 's', promptId: 'p3' }), false);
      } finally {
        console.warn = warn;
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
