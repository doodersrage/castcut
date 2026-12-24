import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  countedReadLines,
  normalizeReadLines,
  pickReadLines,
  READ_LINES_MAX,
  withReadLine,
} from './read-lines';

describe('lines read aloud, remembered', () => {
  it('keeps the newest, moves a re-read line to the end, drops the oldest past the limit', () => {
    let list = withReadLine({}, 'line:a:Hi', '/a.wav', 2);
    list = withReadLine(list, 'line:b:Yes', '/b.wav', 2);
    list = withReadLine(list, 'line:a:Hi', '/a2.wav', 2);
    assert.deepEqual(list, { 'line:b:Yes': '/b.wav', 'line:a:Hi': '/a2.wav' });
    list = withReadLine(list, 'ad:Waves', '/c.wav', 2);
    assert.deepEqual(Object.keys(list), ['line:a:Hi', 'ad:Waves']);
  });

  it('reads only addresses from what was stored, past the stills’ limit', () => {
    assert.deepEqual(normalizeReadLines(null), {});
    assert.deepEqual(normalizeReadLines({ a: '/a.wav', b: 4, '': '/x.wav' }), { a: '/a.wav' });
    const many = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`k${i}`, `/${i}.wav`]));
    assert.equal(Object.keys(normalizeReadLines(many)).length, 3000);
  });

  it('lines read never push a speech span out: spans have a limit of their own (#511)', () => {
    const none = 'line-span-v4:/old.mp4';
    let list = withReadLine({ [none]: 'none' }, 'line:a:Hi', '/a.wav', 2);
    for (const word of ['b', 'c', 'd']) list = withReadLine(list, `line:${word}`, `/${word}.wav`, 2);
    assert.deepEqual(list, { [none]: 'none', 'line:c': '/c.wav', 'line:d': '/d.wav' });
    assert.equal(countedReadLines(list), 2);
    // Its own limit: the oldest span goes for a newer one, never a line.
    list = withReadLine(list, 'line-span-v4:/b.mp4', 'none', 2);
    list = withReadLine(list, 'line-span-v4:/c.mp4', 'none', 2);
    assert.deepEqual(Object.keys(list), [
      'line:c',
      'line:d',
      'line-span-v4:/b.mp4',
      'line-span-v4:/c.mp4',
    ]);
    // A full list stored by an earlier version, read back: the old span is still there.
    const full = Object.fromEntries([
      [none, 'none'],
      ...Array.from({ length: READ_LINES_MAX + 5 }, (_, i) => [`k${i}`, `/${i}.wav`]),
    ]);
    const read = normalizeReadLines(full);
    assert.equal(read[none], 'none');
    assert.equal(countedReadLines(read), READ_LINES_MAX);
    assert.ok(!('k4' in read) && 'k5' in read);
  });

  it('picks the server’s read first, then this browser’s, and leaves out what neither has', () => {
    assert.deepEqual(
      pickReadLines(
        ['narration:woman:Hi', 'sline2:a', 'secs:sline2:a', 'ad:man:Waves'],
        { 'narration:woman:Hi': '/server.wav', 'secs:sline2:a': '' },
        { 'narration:woman:Hi': '/browser.wav', 'sline2:a': '/b.wav', 'secs:sline2:a': '2.4' }
      ),
      { 'narration:woman:Hi': '/server.wav', 'sline2:a': '/b.wav', 'secs:sline2:a': '2.4' }
    );
  });
});
