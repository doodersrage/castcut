import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { REVIEW_SHEET_KEY_PREFIX, reviewSheetHtml } from './review-sheet';

const html = reviewSheetHtml({
  set: 'r111-pilot',
  takes: [
    {
      promptId: 'p1',
      image: 'images/p1.png',
      findings: [{ id: 'p1:outfit-miss', label: 'Outfit check: white coveralls </script><b>x' }],
    },
    { promptId: 'p2', image: 'images/p2.png', findings: [] },
  ],
});

const sheetData = () => {
  const match = /<script id="sheet-data" type="application\/json">([^\n]*?)<\/script>/.exec(html);
  assert.ok(match, 'the sheet carries its data');
  return JSON.parse(match[1]!) as {
    set: string;
    reasons: { id: string }[];
    takes: { id: string; image: string; f: string }[];
  };
};

describe('the blind review sheet (#111)', () => {
  it('shows no finding in the page: they are carried encoded and shown only after the verdict', () => {
    assert.ok(!html.includes('white coveralls'), 'no finding words in the page');
    assert.ok(!html.includes('outfit-miss'), 'no finding ids either');
    const data = sheetData();
    const decoded = JSON.parse(Buffer.from(data.takes[0]!.f, 'base64').toString('utf8'));
    assert.deepEqual(decoded, [
      { id: 'p1:outfit-miss', label: 'Outfit check: white coveralls </script><b>x' },
    ]);
    // The findings box starts hidden, and the script reveals it only on a locked verdict.
    assert.match(html, /<fieldset id="findings-box" hidden>/);
    assert.match(html, /\$\('findings-box'\)\.hidden = !a\.locked/);
  });

  it('asks Good or Reject, a reason from the seven, and gives one line on Done', () => {
    const data = sheetData();
    assert.equal(data.set, 'r111-pilot');
    assert.deepEqual(
      data.reasons.map(reason => reason.id),
      ['pose', 'outfit', 'colour', 'place', 'body', 'hands', 'other']
    );
    assert.deepEqual(
      data.takes.map(take => [take.id, take.image]),
      [
        ['p1', 'images/p1.png'],
        ['p2', 'images/p2.png'],
      ]
    );
    for (const id of ['good', 'reject', 'lock', 'done', 'done-line']) {
      assert.ok(html.includes(`id="${id}"`), id);
    }
  });

  it('a set name cannot break out of the page', () => {
    const page = reviewSheetHtml({ set: '</script><script>alert(1)</script>', takes: [] });
    assert.equal(page.match(/<\/script>/g)?.length, 2, 'only the page’s own two scripts end');
    assert.ok(!page.includes('<title>Review sheet: </script>'));
  });

  it('its browser key is on the storage list (src/lib/storage/browser-keys.json)', () => {
    const list = JSON.parse(
      readFileSync(path.join(process.cwd(), 'src/lib/storage/browser-keys.json'), 'utf8')
    ) as { keys: { prefix?: string; owner: string }[] };
    const entry = list.keys.find(key => key.prefix === REVIEW_SHEET_KEY_PREFIX);
    assert.equal(entry?.owner, 'src/lib/checks/review-sheet.ts');
  });
});
