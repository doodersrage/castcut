/** What Cut says about lines it couldn't read, or read in another voice (#627). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutLineReportText, reportCutLines } from './cut-line-report';
import { cutSpeakerOf, spokenLinesOf } from './cut-lines';

const people = ['Wren', 'Wren', 'Rob', 'Matéo', 'Matéo Ruiz', 'Mary Anne Lane', 'Kit 2'].map(
  (name, index) => ({ id: `c${index}`, name })
);
const still = (caption: string, more = {}) => ({ key: 's1', kind: 'still', caption, ...more });
const said = (...captions: string[]) =>
  cutLineReportText(reportCutLines(captions.map(caption => still(caption)), people));

describe('reportCutLines (#627)', () => {
  it('says nothing for a line read in its own voice, whatever stands before the name', () => {
    assert.equal(said('The two of them. Rob says: “Hello.”'), null);
    assert.equal(said('They wait and Rob says: “Hello.”'), null);
  });

  it('counts the lines with no voice and names who says them', () => {
    assert.equal(
      said('Matéo says: “Hello.”', 'A bar. Kit 2 says: “Two.”', 'Kit 2 says: “Three.”'),
      '3 lines of Matéo and Kit 2 have no voice in this film: Cut can’t read the name.'
    );
    assert.equal(
      said('In the bar, José says: “Hola.”'),
      '1 line of José has no voice in this film: Cut can’t read the name.'
    );
  });

  it('says when only part of a name was read', () => {
    for (const name of ['Matéo Ruiz', 'Mary Anne Lane']) {
      assert.equal(
        said(`${name} says: “Ready.”`),
        `1 line of ${name} isn’t in their own voice: Cut read only part of the name.`
      );
    }
    // "Then Rob" is looked up whole, so Rob's voice isn't found: as Cut does today.
    assert.match(said('Then Rob says: “Ready.”') ?? '', /of Rob isn’t in their own voice/);
  });

  it('says whose voice two people of one name get, once', () => {
    assert.equal(
      said('Wren says: “One.”', 'Wren says: “Two.”'),
      '2 of your Cast are called Wren: the lines are in the voice of the one saved last.'
    );
  });

  it('a first line that is skipped for a later one counts as silent', () => {
    assert.match(said('Matéo says: “Hi.” Rob says: “Yo.”') ?? '', /^1 line of Matéo has no voice/);
  });

  it('says nothing for someone who isn’t in Cast, the lead, a clip or a narrated shot', () => {
    assert.equal(said('Jonas says: “Hello.”'), null);
    const quiet = [
      still('Matéo says: “Hi.”', { stillLine: 'Hers.' }),
      still('Matéo says: “Hi.”', { kind: 'clip' }),
      still('Matéo says: “Hi.”', { narrationUrl: '/n.wav' }),
      still('A quiet street.'),
    ];
    assert.equal(cutLineReportText(reportCutLines(quiet, people)), null);
  });

  it('agrees with what Cut reads: silent has no line, another voice finds no such Cast', () => {
    const shots = [
      'Matéo says: “a.”',
      'Matéo Ruiz says: “b.”',
      'Rob says: “c.”',
      'Then Rob says: “d.”',
    ].map((caption, index) => ({ key: `k${index}`, kind: 'still', caption }));
    const report = reportCutLines(shots, people);
    const read = new Map(
      spokenLinesOf(shots).map(({ shot, said: line }) => [
        shot.key,
        cutSpeakerOf(line, { lead: undefined, people })?.name,
      ])
    );
    assert.deepEqual(report.silent.map(line => line.shotKey), ['k0']);
    assert.equal(read.has('k0'), false);
    assert.deepEqual(report.otherVoice.map(line => line.shotKey), ['k1', 'k3']);
    for (const line of report.otherVoice) assert.notEqual(read.get(line.shotKey), line.name);
    assert.equal(read.get('k2'), 'Rob');
  });
});
