/**
 * A download from the page says what happened: the lightbox shows a refused download
 * (downloadRefusal), Story's download shows what it left out or why it was refused
 * (runDownloadWithNotice) — never swallowed.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { downloadRefusal, runDownloadWithNotice } from './download-notice';

describe('download notices (download-notice.ts)', () => {
  it('a refused download’s words reach the lightbox; one that went says nothing', async () => {
    const refusal = '1 picture left out — still waiting for the picture check.';
    assert.equal(
      await downloadRefusal(async () => {
        throw new Error(refusal);
      }),
      refusal
    );
    assert.equal(await downloadRefusal(async () => undefined), null);
    assert.equal(
      await downloadRefusal(async () => {
        throw 'odd';
      }),
      'Could not download it.'
    );
  });

  it('Story’s download: what it left out is said; a refusal goes to the error; a clean one clears both', async () => {
    const said: Array<string | null> = [];
    const failed: string[] = [];
    const say = (note: string | null) => said.push(note);
    const fail = (message: string) => failed.push(message);

    await runDownloadWithNotice(
      async () => ({ message: "1 withheld picture left out — the adult check hasn't passed it." }),
      say,
      fail
    );
    assert.deepEqual(said, [null, "1 withheld picture left out — the adult check hasn't passed it."]);
    assert.deepEqual(failed, []);

    said.length = 0;
    await runDownloadWithNotice(
      async () => {
        throw new Error("This ZIP can't leave the app: the adult check record could not be read.");
      },
      say,
      fail,
      'Could not download the story.'
    );
    assert.deepEqual(said, [null]);
    assert.deepEqual(failed, ["This ZIP can't leave the app: the adult check record could not be read."]);

    said.length = 0;
    await runDownloadWithNotice(async () => ({ message: '' }), say, fail);
    assert.deepEqual(said, [null, null]);
  });
});

describe('where those words are shown', () => {
  const source = (file: string) => readFileSync(join(process.cwd(), file), 'utf8');

  it('the lightbox shows a refused download (Gallery and Story pictures and clips)', () => {
    const lightbox = source('src/components/ui/ImageLightbox.tsx');
    assert.match(lightbox, /downloadRefusal\(\(\) => onDownloadImageProp\(at\)\)/);
    assert.match(lightbox, /data-testid="lightbox-download-refused"/);
  });

  it('Story’s reel and the Gallery lightbox pass a refusal on instead of swallowing it', () => {
    const reel = source('src/components/RoleplayStoryReel.tsx');
    const at = reel.indexOf('await downloadRoleplayUrl(');
    assert.ok(at > 0);
    assert.doesNotMatch(reel.slice(at - 200, at + 300), /catch\s*\{/);
    const gallery = source('src/hooks/useGalleryLightboxBindings.ts');
    assert.doesNotMatch(gallery, /downloadGalleryImage\([^)]*\);\s*\}\s*catch/);
  });

  it('Story shows what its download left out, by the button and on the end line', () => {
    const sections = source('src/components/roleplay/RoleplayToolSections.tsx');
    assert.match(sections, /data-testid="story-download-note"/);
    assert.match(sections, /\{downloadButton\}\s*\{downloadNote\}/);
    assert.match(sections, /<\/StoryEndLine>|\/>\s*\{downloadNote\}/);
    const actions = source('src/hooks/useRoleplaySessionActions.ts');
    assert.match(actions, /runDownloadWithNotice\(/);
    assert.match(actions, /setDownloadNote,\s*setError,/);
  });
});

describe('each save the page makes asks the server first (wiring)', () => {
  const source = (file: string) => readFileSync(join(process.cwd(), file), 'utf8');
  const before = (text: string, first: string, then: string) => {
    const a = text.indexOf(first);
    const b = text.indexOf(then, a);
    assert.ok(a >= 0, `${first} is there`);
    assert.ok(b > a, `${first} comes before ${then}`);
  };

  it('a film recorded in the page asks about its shots before it loads them', () => {
    const assemble = source('src/lib/video/assemble.ts');
    const body = assemble.slice(assemble.indexOf('export async function assembleFilmBlob('));
    before(body, 'await refuseServerHeldFilmShots(shots)', 'resolvePlayableUrl(shot.url)');
  });

  it('a poster asks before it is drawn', () => {
    const poster = source('src/lib/film/poster.ts');
    before(poster, 'await refuseHeldPageSave(', 'posterSizeFor(input.resolution)');
  });

  it('a Cut frame asks about what it shows before it is drawn', () => {
    const preview = source('src/hooks/useCutPreview.ts');
    const body = preview.slice(preview.indexOf('const exportFrame = useCallback('));
    before(body, 'await refuseHeldCutFrame(sources, shot.entryId)', 'const image =');
    assert.match(preview, /sources: cutFrameSources\(prepared\.shots, played\)/);
  });
});

describe('what a page-built file says of items the server could not read just now', () => {
  it('one and many, in the reviewed words; none says nothing', async () => {
    const { unreadLeftOutMessage } = await import('../adult/untraced-waiting');
    assert.equal(
      unreadLeftOutMessage(1),
      "1 item left out — it couldn't be checked just now. Try again in a minute."
    );
    assert.equal(
      unreadLeftOutMessage(3),
      "3 items left out — they couldn't be checked just now. Try again in a minute."
    );
    assert.equal(unreadLeftOutMessage(0), '');
  });
});
