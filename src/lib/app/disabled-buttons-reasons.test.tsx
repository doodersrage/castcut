import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { CardAction, MainButton, StepButton } from '../../components/ui/clickables/buttons';
import QueueOrchestrationPanel from '../../components/QueueOrchestrationPanel';

const noop = () => undefined;
const root = path.resolve(process.cwd(), 'src/components');

const EXPECTED: Array<{ file: string; reasons: string[] }> = [
  {
    file: 'CharacterEpisodeCut.tsx',
    reasons: ['Add at least one shot to cut the episode.'],
  },
  {
    file: 'CharacterFilmStudio.tsx',
    reasons: [
      'Already first.',
      'Already last.',
      'Choose a still to add.',
      'Include at least one shot to assemble the film.',
      'Include at least one shot to save a poster.',
    ],
  },
  {
    file: 'FilmReviewPage.tsx',
    reasons: ['Write a comment first.'],
  },
  {
    file: 'InpaintMaskEditor.tsx',
    reasons: ['Draw a mask first.'],
  },
  {
    file: 'QueueOrchestrationPanel.tsx',
    // (The held jobs' own buttons are in HeldBestJobsControls; the panel's row below shows them.)
    reasons: ['No pending jobs to poll.'],
  },
];

describe('disabled buttons say why across the 5 updated components', () => {
  it('each of the 5 files uses disabledReason with clear text for every updated button', () => {
    for (const entry of EXPECTED) {
      const src = fs.readFileSync(path.join(root, entry.file), 'utf8');
      for (const reason of entry.reasons) {
        assert.ok(
          src.includes(reason),
          `${entry.file} should include disabledReason "${reason}"`
        );
      }
    }
  });

  it('shows the reason while unavailable, clears it when ready, and blocks double-clicks while loading', () => {
    for (const [label, render] of [
      [
        'MainButton',
        (reason: string | null, loading: boolean) =>
          renderToStaticMarkup(
            <MainButton onClick={noop} disabledReason={reason} loading={loading}>
              Cut episode
            </MainButton>
          ),
      ],
      [
        'StepButton',
        (reason: string | null, loading: boolean) =>
          renderToStaticMarkup(
            <StepButton onClick={noop} disabledReason={reason} loading={loading}>
              Flush held Best
            </StepButton>
          ),
      ],
      [
        'CardAction',
        (reason: string | null, loading: boolean) =>
          renderToStaticMarkup(
            <CardAction label="Clear" onClick={noop} disabledReason={reason} loading={loading}>
              Clear
            </CardAction>
          ),
      ],
    ] as const) {
      const inert = render('Not ready yet.', false);
      assert.match(inert, /aria-disabled="true"/, `${label}: aria-disabled when inert`);
      assert.match(inert, /role="tooltip"[^>]*>Not ready yet\./, `${label}: tooltip text`);

      const ready = render(null, false);
      assert.doesNotMatch(ready, /aria-disabled="true"/, `${label}: enabled when ready`);
      assert.doesNotMatch(ready, /role="tooltip"/, `${label}: no tooltip when ready`);

      const busy = render(null, true);
      assert.match(busy, /aria-busy="true"/, `${label}: aria-busy while loading`);
      assert.match(busy, /disabled=""/, `${label}: disabled while loading`);
    }
  });
  it('renders the real QueueOrchestrationPanel with unavailable buttons showing their reasons', () => {
    const out = renderToStaticMarkup(<QueueOrchestrationPanel />);
    assert.match(out, /aria-disabled="true"/);
    assert.match(out, /role="tooltip"[^>]*>No held Best jobs\./);
    assert.match(out, /role="tooltip"[^>]*>No pending jobs to poll\./);
  });

  it('ComfyClusterSettingsPanel Remove button asks before removing a host', () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), 'src/components/settings/ComfyClusterSettingsPanel.tsx'),
      'utf8'
    );
    const dangerBlock = source.match(/<DangerAction[\s\S]*?>\s*Remove\s*<\/DangerAction>/);
    assert.ok(dangerBlock, 'expected DangerAction Remove button');
    assert.doesNotMatch(dangerBlock[0], /confirm=\{null\}/, 'Remove must ask before removing');
    assert.match(dangerBlock[0], /confirm=\{\{[\s\S]*what:\s*'Remove'/);
  });

  it('clickables preserve both data-testid and testId props', () => {
    assert.match(
      renderToStaticMarkup(<StepButton data-testid="from-attr">Go</StepButton>),
      /data-testid="from-attr"/
    );
    assert.match(
      renderToStaticMarkup(<StepButton testId="from-prop">Go</StepButton>),
      /data-testid="from-prop"/
    );
  });
});
