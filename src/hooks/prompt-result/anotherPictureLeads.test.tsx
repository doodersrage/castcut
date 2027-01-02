/**
 * Compose's `anotherPictureLeads`: with it, Edit strength no longer holds Image 1's face or framing
 * on a transfer whose person, pose or scene comes from another picture. Nothing else sets it, and
 * without it every tool's prompt is, to the byte, what it was.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TurboEditStrength } from '../../lib/engine/turbo-edit-strength';
import { applyTurboEditStrengthToPrompt } from '../../lib/engine/turbo-edit-strength';
import { prepareQueuePrompts } from '../../lib/queue/prompt-prep';

const TURBO = 'qwen-image-2.1-edit-turbo-8' as const;
const WORDS = 'Replace the woman with the man from Image 2.';
const TAIL =
  'photorealistic, natural lighting, realistic skin texture with subtle pores, soft highlight rolloff, not airbrushed, accurate anatomy, fine surface detail, cinematic depth of field. clean unmarked skin with no tattoos or body ink.';
const STRENGTHS: TurboEditStrength[] = ['gentle', 'balanced', 'strong'];
const queued = async (
  tool: string,
  turboEditStrength: TurboEditStrength,
  anotherPictureLeads?: boolean
) =>
  (
    await prepareQueuePrompts({
      model: TURBO,
      positive: WORDS,
      tool,
      turboEditStrength,
      anotherPictureLeads,
      realismMode: 'realistic',
      anatomyMode: 'standard',
    })
  ).positive;

describe('Edit strength when another picture supplies the person, pose or scene', () => {
  it('claims neither Image 1’s face nor its framing', async () => {
    assert.deepEqual(await Promise.all(STRENGTHS.map(id => queued('compose', id, true))), [
      `Make only this change: ${WORDS} ${TAIL} Everything not named here stays the same.`,
      `Edit Image 1: ${WORDS} ${TAIL} Keep everything not named here.`,
      `Carry out this change fully, even if lighting, wardrobe, or background must change: ${WORDS} ${TAIL} The requested change is required — do not return an unchanged photo.`,
    ]);
  });

  it('a prompt taken from a finished picture is not wrapped twice', () => {
    for (const id of STRENGTHS) {
      const once = applyTurboEditStrengthToPrompt(WORDS, TURBO, id, { anotherPictureLeads: true });
      const again = applyTurboEditStrengthToPrompt(once, TURBO, id, { anotherPictureLeads: true });
      assert.equal(again, once);
      assert.equal(
        applyTurboEditStrengthToPrompt(once, TURBO, 'balanced'),
        applyTurboEditStrengthToPrompt(WORDS, TURBO, 'balanced')
      );
    }
  });

  it('Short, Outfit and Story prompts are unchanged, and Compose’s own without it', async () => {
    for (const tool of ['day', 'fitting', 'roleplay']) {
      for (const id of STRENGTHS) assert.equal(await queued(tool, id), `${WORDS} ${TAIL}`);
    }
    assert.deepEqual(await Promise.all(STRENGTHS.map(id => queued('compose', id))), [
      `Do not restyle Image 1. Only this change: ${WORDS} ${TAIL} Everything else stays the same — pose, framing, lighting, wardrobe, and background.`,
      `Edit Image 1: ${WORDS} ${TAIL} Keep facial identity and camera framing.`,
      `Carry out this change on Image 1 even if lighting, wardrobe, or background must change. Keep facial likeness only: ${WORDS} ${TAIL} The requested change is required — do not return an unchanged photo.`,
    ]);
  });

  it('the pipeline passes it on, to the copied prompt and to the queue', async () => {
    let copied = '';
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async (text: string) => void (copied = text) } },
    });
    mock.method(globalThis, 'setTimeout', () => 0);
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { setTimeout } });
    const { usePromptResultTransforms } = await import('./usePromptResultTransforms');
    const sent: Array<{ prompt: string; leads?: boolean }> = [];
    let run: ReturnType<typeof usePromptResultTransforms>['runExportPipeline'];
    function Probe() {
      run = usePromptResultTransforms(
        { tool: 'compose', model: TURBO, autoFixRules: true },
        {
          diagnostics: null,
          lintPrompt: async () => null,
          applyRuleFix: async () => ({}),
          saveHistory: () => undefined,
          sendComfyUi: async (prompt, _sport, _id, options) => {
            const { anotherPictureLeads: leads } = options as { anotherPictureLeads?: boolean };
            sent.push({ prompt, leads });
            return 'job';
          },
          setFixStatus: () => undefined,
        }
      ).runExportPipeline;
      return null;
    }
    renderToStaticMarkup(<Probe />);
    await run!(WORDS, () => undefined, { queueComfyUi: true, anotherPictureLeads: true });
    mock.restoreAll();
    assert.deepEqual(sent, [{ prompt: WORDS, leads: true }]);
    assert.equal(/facial|framing/.test(copied), false);
    assert.ok(copied.includes(WORDS));
  });
});
