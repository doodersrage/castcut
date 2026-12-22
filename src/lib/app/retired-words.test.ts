import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findRetiredWords, retiredWordsChecksFile } from './retired-words';

describe('retired words in the docs', () => {
  it('finds each old name, by line', () => {
    const hits = findRetiredWords(
      'Open the Play workspace.\nWhile a Scene run renders.\nSee the [Play film guide](play-guide.md).\nThe pose Director.'
    );
    assert.deepEqual(
      hits.map(hit => [hit.line, hit.found]),
      [
        [1, 'Play workspace'],
        [2, 'Scene run'],
        [3, 'Play film'],
        [4, 'pose Director'],
      ]
    );
    assert.equal(hits[1]!.use, 'run');
  });

  it('finds the Film step and phone names retired by Film item 1', () => {
    const hits = findRetiredWords(
      [
        'On the desk Film hub.',
        'Open Mobile Studio on the phone.',
        'Castcut phone and Castcut Film.',
        '**Create & continue to Look**.',
        'On a phone, under **More → Director**.',
        'Cast → Look → Outfit → Short.',
        'Time from film campaign start.',
        'Story has **Cut film →**.',
      ].join('\n')
    );
    assert.deepEqual(
      hits.map(hit => [hit.line, hit.found]),
      [
        [1, 'Film hub'],
        [2, 'Mobile Studio'],
        [3, 'Castcut phone'],
        [4, 'Create & continue'],
        [5, 'More → Director'],
        [6, '→ Look'],
        [7, 'film campaign'],
        [8, 'Cut film →'],
      ]
    );
  });

  it('finds Play checks, now Checks in Settings', () => {
    const hits = findRetiredWords(
      [
        'Settings → Overview → Play checks shows what is missing.',
        'ComfyUI-ReActor (Install in Play checks).',
        'The other Play-check switches.',
      ].join('\n')
    );
    assert.deepEqual(
      hits.map(hit => [hit.line, hit.found]),
      [
        [1, 'Play checks'],
        [2, 'Play checks'],
        [3, 'Play-check'],
      ]
    );
    assert.equal(hits[0]!.use, 'Checks (Settings → Overview → Checks)');
  });

  it("finds Story's old beats, now scenes", () => {
    const hits = findRetiredWords(
      ['Each Story beat card.', '**1–4** pick a beat · **R** rolls new beats.'].join('\n')
    );
    assert.deepEqual(
      hits.map(hit => hit.found),
      ['Story beat', 'pick a beat']
    );
    assert.deepEqual(
      findRetiredWords('**R** rolls new beats.').map(hit => hit.found),
      ['new beats']
    );
    assert.deepEqual(
      findRetiredWords('- **Beat picker first** (desk + phone).').map(hit => hit.found),
      ['Beat picker']
    );
    assert.deepEqual(
      findRetiredWords(['Roll story beats.', 'Tap a beat to start.'].join('\n')).map(hit => hit.found),
      ['story beats', 'Tap a beat']
    );
    // Still allowed: Short's action line, the Move director, the writer's beat board, new beats
    // a writer adds, the Story bible, and a script's Scene.
    assert.deepEqual(
      findRetiredWords(
        '+ Add a beat; beats on the 3D body; a beat board; write new beats; the Story bible; Scene 3 of the script.'
      ),
      []
    );
  });

  it("finds Short's old slot, now a moment", () => {
    const hits = findRetiredWords(
      ['Open its **slot sheet**.', '⋯ → *Edit slot*.', 'Queue this slot only.'].join('\n')
    );
    assert.deepEqual(
      hits.map(hit => hit.found),
      ['slot sheet', 'Edit slot', 'this slot only']
    );
    assert.deepEqual(
      findRetiredWords(
        [
          'Each slot’s Narration.',
          'From slot to slot.',
          'For every slot.',
          'A second slot.',
          'Check the slot has a Setting.',
          'The Day slots.',
        ].join('\n')
      ).map(hit => hit.found),
      ['Each slot', 'slot to slot', 'every slot', 'second slot', 'the slot has', 'Day slots']
    );
    // An image slot, and the plan's slots in general, keep the word.
    assert.deepEqual(findRetiredWords('Image 2 takes the slot; four time slots.'), []);
  });

  it('finds the old plate names, now plate and dressed plate', () => {
    const hits = findRetiredWords(
      [
        'Add a look plate on Cast.',
        'The Cast plate on white.',
        'Outfit plates made by a job.',
        'Face plate + face finish.',
      ].join('\n')
    );
    assert.deepEqual(
      hits.map(hit => hit.found),
      ['look plate', 'Cast plate', 'Outfit plates', 'Face plate']
    );
    assert.deepEqual(findRetiredWords('The plate, the dressed plate, a full-body plate.'), []);
  });

  it("finds Cast's old Bible tab, now the Character bible", () => {
    const hits = findRetiredWords(
      ['Open Bible → Voice.', 'In the **Bible** tab.', 'Cast → Bible.'].join('\n')
    );
    assert.deepEqual(
      hits.map(hit => hit.found),
      ['Bible →', '**Bible**', '→ Bible']
    );
    assert.deepEqual(
      findRetiredWords('Character bible → Voice; the Story bible; a bible.'),
      []
    );
  });

  it('leaves the Film item 1 words that still mean something', () => {
    assert.deepEqual(
      findRetiredWords(
        [
          '**Cut film** encodes it.',
          'Open Cut → on Short; Phone view; More → Film Director.',
          'Pick a look; Look packs; the Look row in the Gallery.',
          'Studio campaign runner and campaign templates.',
          'Press **Create**.',
        ].join('\n')
      ),
      []
    );
  });

  it('leaves the words that still mean something', () => {
    assert.deepEqual(
      findRetiredWords(
        [
          'Settings → Overview → Checks shows what is missing.',
          'Registered by Play — the classic app shows no Clip group.',
          'Play another still / clip.',
          "A script's scene, and Story's scene sheet.",
          'Start the run on the Shot page; the Film Director page; the Move director.',
          'Scene / Film is a first-run goal.',
        ].join('\n')
      ),
      []
    );
  });

  it('reads the docs and the README, not history or the glossary', () => {
    assert.equal(retiredWordsChecksFile('docs/play-guide.md'), true);
    assert.equal(retiredWordsChecksFile('README.md'), true);
    assert.equal(retiredWordsChecksFile('docs/glossary.md'), false);
    assert.equal(retiredWordsChecksFile('CHANGELOG.md'), false);
    assert.equal(retiredWordsChecksFile('docs/archive/release-notes-2.3.md'), false);
    assert.equal(retiredWordsChecksFile('docs/performance/real-run-2026-10-27.md'), false);
    assert.equal(retiredWordsChecksFile('src/components/HomeDashboard.tsx'), false);
    assert.equal(retiredWordsChecksFile('docs/screenshots/film.png'), false);
  });
});
