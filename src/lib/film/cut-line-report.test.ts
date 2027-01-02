/**
 * #627 (Round 144): Pure report for Cut's spoken-line reader without changing
 * `stillLineOf` or `cutSpeakerOf`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatCutLineReport, reportCutSpeakerLines } from './cut-line-report';

const people = [
  { id: 'wren-new', name: 'Wren' },
  { id: 'wren-old', name: 'Wren' },
  { id: 'rob', name: 'Rob' },
  { id: 'mateo', name: 'Matéo' },
  { id: 'mary', name: 'Mary Anne Lane' },
];

const still = (key: string, caption: string) => ({ key, kind: 'still', caption });

describe('reportCutSpeakerLines (#627)', () => {
  it('reports accented single name ("Matéo") as unread', () => {
    const report = reportCutSpeakerLines([still('s1', 'Matéo says: “Hello.”')], people);
    assert.deepEqual(report.unread.map(u => u.name), ['Matéo']);
    assert.equal(formatCutLineReport(report), '1 line couldn’t be read for Matéo.');
  });

  it('reports numbered name ("Wren 2") as unread', () => {
    const report = reportCutSpeakerLines([still('s2', 'Wren 2 says: “Wait up.”')], people);
    assert.deepEqual(report.unread.map(u => u.name), ['Wren 2']);
    assert.equal(formatCutLineReport(report), '1 line couldn’t be read for Wren 2.');
  });

  it('reports partially-matched accented full name ("Matéo Ruiz") with the full name', () => {
    const report = reportCutSpeakerLines([still('s3', 'Matéo Ruiz says: “Ready.”')], people);
    assert.deepEqual(report.unread.map(u => u.name), ['Matéo Ruiz']);
  });

  it('reports three-word name ("Mary Anne Lane") with the full name', () => {
    const report = reportCutSpeakerLines([still('s4', 'Mary Anne Lane says: “On my way.”')], people);
    assert.deepEqual(report.unread.map(u => u.name), ['Mary Anne Lane']);
  });

  it('reports unknown speaker with no matching Cast as unread', () => {
    const report = reportCutSpeakerLines([still('s5', 'Unknown says: “Who is there?”')], people);
    assert.deepEqual(report.unread.map(u => u.name), ['Unknown']);
  });

  it('reports shared name ("Wren") with the first Cast used and leaves single match ("Rob") quiet', () => {
    const report = reportCutSpeakerLines(
      [still('s6', 'Wren says: “Hi.”'), still('s7', 'Rob says: “Hey.”')],
      people
    );
    assert.deepEqual(report.unread, []);
    assert.deepEqual(report.shared, [
      { name: 'Wren', usedId: 'wren-new', usedName: 'Wren', count: 2 },
    ]);
    assert.equal(
      formatCutLineReport(report),
      '2 Casts share the name Wren; used Wren’s voice.'
    );
  });

  it('returns null when every line reads cleanly for a unique Cast', () => {
    const report = reportCutSpeakerLines(
      [still('s8', 'Rob says: “All good.”'), { key: 's9', kind: 'still', spoken: 'Lead line.' }],
      people
    );
    assert.deepEqual(report, { unread: [], shared: [] });
    assert.equal(formatCutLineReport(report), null);
  });
});
