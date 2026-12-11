import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MOBILE_STUDIO_PRIMARY_TAB_IDS, MOBILE_STUDIO_TABS } from '../app/mobile-studio';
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

  it('the phone dock is the desk dock in the same order, less Script', () => {
    const desk = FILM_DOCK_TABS.filter(tab => tab.primary && tab.href !== '/script').map(
      tab => tab.label
    );
    const phone = MOBILE_STUDIO_PRIMARY_TAB_IDS.map(
      id => MOBILE_STUDIO_TABS.find(tab => tab.id === id)?.label
    );
    assert.deepEqual(phone, desk);
  });

  it('the phone names Film Director as the desk sidebar does', () => {
    assert.equal(sidebarLabel('/production'), 'Film Director');
    assert.equal(phoneLabel('/m/production'), 'Film Director');
  });

  it('the phase strips inside Short and Story name the step Cut too', async () => {
    const { PLAY_DAY_PHASES, PLAY_STORY_PHASES } = await import('./step-machine');
    assert.equal(PLAY_DAY_PHASES.find(phase => phase.id === 'cut')?.label, 'Cut');
    assert.equal(PLAY_STORY_PHASES.find(phase => phase.id === 'cut')?.label, 'Cut');
  });
});
