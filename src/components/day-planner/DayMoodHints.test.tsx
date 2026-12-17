/**
 * Mood 5B outcome (c): the Short's Intimate note (DayPlanBar DayMoodHints `short`), on the Short's
 * picker only — desk (DayBoardSection) and phone (MobileDayToolSections) — never Scene's.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { DayMoodHints, SHORT_INTIMATE_EVERY_MOMENT_NOTE } from './DayPlanBar';

const html = (mood: string, short: boolean) =>
  renderToStaticMarkup(
    <DayMoodHints dayMood={mood as never} intimateMix="mixed" intimateEnabled short={short} />
  );

describe('the Short’s Intimate note', () => {
  it('reads as written', () => {
    assert.equal(
      SHORT_INTIMATE_EVERY_MOMENT_NOTE,
      'The Intimate mood applies to every moment of this Short. Set a Shot’s own mood to change one.'
    );
  });

  it('shows under the Short’s picker only while Intimate is picked', () => {
    assert.equal(html('intimate', true).match(/short-intimate-every-moment/g)?.length, 1);
    for (const mood of ['everyday', 'suggestive', 'sport', 'vacation']) {
      assert.doesNotMatch(html(mood, true), /short-intimate-every-moment/, mood);
    }
    assert.doesNotMatch(html('intimate', false), /short-intimate-every-moment/, 'not on Scene');
  });

  it('shows no note for Intimate · Playful', () => {
    assert.doesNotMatch(html('raunchy', true), /short-intimate-every-moment/);
  });

});
