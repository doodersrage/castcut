import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MOBILE_STUDIO_PRIMARY_TAB_IDS,
  MOBILE_STUDIO_TABS,
  MOBILE_STUDIO_WIDE_TAB_IDS,
  type MobileStudioTabId,
} from '../app/mobile-studio';
import { flattenAppNavLinks } from '../app/nav-catalog';
import { FILM_DOCK_TABS } from './film-dock-tabs';
import { derivePlayJourney, resolvePlayStepHref } from './step-machine';

/**
 * Film item 1: one name per page. The film's steps row, the desk Film dock, the phone dock and
 * the Studio sidebar must call the same page the same thing (the names are in docs/glossary.md).
 * Before: the step said "Cut film" where both docks said "Cut", and the phone said "Director"
 * where the desk said "Film Director".
 */

/** The phone route for a desk route (lib/app/mobile-studio.ts), or null if the phone has none. */
function phoneHref(deskHref: string): string | null {
  if (deskHref === '/play') return '/m/film';
  if (deskHref === '/characters') return '/m';
  const href = `/m${deskHref}`;
  return MOBILE_STUDIO_TABS.some(tab => tab.href === href) ? href : null;
}

function deskLabel(href: string): string | undefined {
  return FILM_DOCK_TABS.find(tab => tab.href === href)?.label;
}

function phoneLabel(href: string): string | undefined {
  return MOBILE_STUDIO_TABS.find(tab => tab.href === href)?.label;
}

function sidebarLabel(href: string): string | undefined {
  return flattenAppNavLinks().find(link => link.href === href)?.label;
}

describe('Film step names', () => {
  const steps = derivePlayJourney({ campaign: null }).steps;

  it('the steps are Cast, Outfit, Short, Cut and Story', () => {
    assert.deepEqual(
      steps.map(step => step.label),
      ['Cast', 'Outfit', 'Short', 'Cut', 'Story']
    );
  });

  it('each step has the name of the desk tab, phone tab and sidebar link that open its page', () => {
    for (const step of steps) {
      if (step.id === 'script' || step.id === 'run') continue; // the script's row, below
      const href = resolvePlayStepHref(step.id);
      const phone = phoneHref(href);
      assert.ok(phone, `${step.id}: no phone tab for ${href}`);
      assert.equal(deskLabel(href), step.label, `desk dock tab for ${href}`);
      assert.equal(phoneLabel(phone), step.label, `phone dock tab for ${phone}`);
      assert.equal(sidebarLabel(href), step.label, `Studio sidebar link for ${href}`);
    }
  });

  it('every desk tab the phone also has is named the same on both', () => {
    let compared = 0;
    for (const tab of FILM_DOCK_TABS) {
      const phone = phoneHref(tab.href);
      if (!phone) continue; // Script has no phone page.
      assert.equal(phoneLabel(phone), tab.label, `${tab.href} vs ${phone}`);
      compared += 1;
    }
    assert.equal(compared, FILM_DOCK_TABS.length - 1, 'only Script is desk-only');
  });

  const phoneBar = (ids: MobileStudioTabId[]) =>
    ids.map(id => MOBILE_STUDIO_TABS.find(tab => tab.id === id)?.label);

  it('on a phone both bars are Film, Short, Shot, Cut and Gallery, in that order', () => {
    // Owner's choice 2026-12-11 (A): Gallery is the fifth tab; the rest is under More.
    const expected = ['Film', 'Short', 'Shot', 'Cut', 'Gallery'];
    assert.deepEqual(
      FILM_DOCK_TABS.filter(tab => tab.phone).map(tab => tab.label),
      expected,
      'Film page dock below 640 px'
    );
    assert.deepEqual(phoneBar(MOBILE_STUDIO_PRIMARY_TAB_IDS), expected, 'phone view bar');
  });

  it('from 640 px the phone view bar is the desk dock in the same order, less Script', () => {
    const desk = FILM_DOCK_TABS.filter(tab => tab.primary && tab.href !== '/script').map(
      tab => tab.label
    );
    assert.deepEqual(phoneBar(MOBILE_STUDIO_WIDE_TAB_IDS), desk);
  });

  it('the desk header row keeps the seven steps, then Cast and Gallery', () => {
    // `phone` must not leak into the desk's header row (`primary` or `desk`).
    assert.deepEqual(
      FILM_DOCK_TABS.filter(tab => tab.primary || tab.desk).map(tab => tab.label),
      ['Film', 'Short', 'Outfit', 'Story', 'Script', 'Shot', 'Cut', 'Cast', 'Gallery']
    );
  });

  it('every tab that can sit on a bar has an icon, the same on both bars', () => {
    const icons = new Map<string, string>();
    for (const tab of FILM_DOCK_TABS.filter(entry => entry.primary || entry.phone)) {
      assert.ok(tab.icon, `${tab.label}: Film page dock tab without an icon`);
      icons.set(tab.label, tab.icon);
    }
    const onPhoneBar = new Set([...MOBILE_STUDIO_PRIMARY_TAB_IDS, ...MOBILE_STUDIO_WIDE_TAB_IDS]);
    for (const tab of MOBILE_STUDIO_TABS.filter(entry => onPhoneBar.has(entry.id))) {
      assert.ok(tab.icon, `${tab.label}: phone view tab without an icon`);
      assert.equal(tab.icon, icons.get(tab.label), `${tab.label}: same icon on both bars`);
    }
    // One icon per page.
    assert.equal(new Set(icons.values()).size, icons.size);
  });

  it('the phone names Film Director as the desk sidebar does', () => {
    assert.equal(sidebarLabel('/production'), 'Film Director');
    assert.equal(phoneLabel('/m/production'), 'Film Director');
  });

  // Film item 3: a film with a script has its own row. Script is the desk tab and sidebar link of
  // that name (the phone has no Script page: it keeps scripts on /m/scene). Run is not a tab
  // anywhere: it opens Script's run panel for the film's script, so no dock may call a page "Run".
  it('a film with a script: Script is named as its desk tab and sidebar link; Run is no tab', () => {
    const scriptRow = derivePlayJourney({
      filmScript: {
        scriptId: 's',
        castId: 'c',
        name: 'S',
        scenes: 1,
        shotsPlanned: 0,
        shotsMade: 0,
        shotsKept: 0,
        run: null,
        otherRun: null,
        people: { ids: ['c'], total: 1, dressed: 0, notInCast: 0 },
      },
    }).steps;
    assert.deepEqual(
      scriptRow.map(step => step.label),
      ['Cast', 'Outfit', 'Script', 'Run', 'Cut']
    );
    assert.equal(deskLabel('/script'), 'Script');
    assert.equal(sidebarLabel('/script'), 'Script');
    assert.equal(phoneHref('/script'), null, 'the phone has no Script page');
    for (const label of ['Run']) {
      assert.ok(!FILM_DOCK_TABS.some(tab => tab.label === label), `desk dock tab named ${label}`);
      assert.ok(!MOBILE_STUDIO_TABS.some(tab => tab.label === label), `phone tab named ${label}`);
      assert.ok(
        !flattenAppNavLinks().some(link => link.label === label),
        `sidebar link named ${label}`
      );
    }
  });

  it('the phase strips inside Short and Story name the step Cut too', async () => {
    const { PLAY_DAY_PHASES, PLAY_STORY_PHASES } = await import('./step-machine');
    assert.equal(PLAY_DAY_PHASES.find(phase => phase.id === 'cut')?.label, 'Cut');
    assert.equal(PLAY_STORY_PHASES.find(phase => phase.id === 'cut')?.label, 'Cut');
  });
});
