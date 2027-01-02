/**
 * Round 145: Tests for "Make a still" on Cast (PR 1 of PLAN-character-into-cast.md):
 * - Starts closed, does not load its body until opened, has no solid (variant="primary") buttons.
 * - Mounted in both places: Film & media tab above Media (no picker) and bottom of Cast list (picker).
 * - Keeps the 4 adult-check invariants intact (same queue hook, same tool names, no rating/gate
 *   option added or removed, no new picture input).
 * - Phone view keeps /characters?make=still on the desk page while /characters still goes to /m.
 */
import assert from 'node:assert/strict';
// eslint-disable-next-line no-restricted-imports
import fs from 'node:fs';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { phoneViewRedirect } from '@/lib/app/phone-view';
import CastStillSection from './CastStillSection';

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';

describe('CastStillSection (Round 145)', () => {
  it('starts closed without rendering CastStillBody and uses only grey buttons', () => {
    const html = renderToStaticMarkup(React.createElement(CastStillSection, { castName: 'Mia' }));
    assert.match(html, /data-testid="cast-still-section"/);
    assert.match(html, /data-open="false"/);
    assert.match(html, /Make a still/);
    assert.equal(html.includes('data-testid="cast-still-body"'), false);
    assert.equal(html.includes('ui-btn-primary'), false, 'must have no solid primary button');
  });

  it('pins the four adult-check invariants in CastStillBody.tsx', () => {
    const body = fs.readFileSync('src/components/character/CastStillBody.tsx', 'utf8');
    // 1. Same orchestration hook (uses usePromptResultActions) & toolId="character".
    assert.match(body, /useCharacterToolOrchestration\(\)/);
    assert.match(body, /toolId="character"/);
    assert.match(body, /queueVariant="secondary"/);
    // 2. No rating or gate option added or removed.
    assert.doesNotMatch(body, /\brating\s*:/);
    assert.doesNotMatch(body, /\badultGate\b/);
    // 3. No new picture input added.
    assert.doesNotMatch(body, /referenceImage|plateUrl|image1/i);
    // 4. All three modes and their plain-language notes stay.
    assert.match(body, /One person/);
    assert.match(body, /Two people/);
    assert.match(body, /Person in a place/);
    assert.match(body, /Goes to the Gallery, not to/);
    assert.match(body, /Describe the person too:/);
    // No solid primary button inside the body either.
    assert.doesNotMatch(body, /variant="primary"/);
  });

  it('is mounted in both Cast places (Film & media above Media, and bottom of Cast list)', () => {
    const home = fs.readFileSync('src/components/character/CharacterHomeSections.tsx', 'utf8');
    assert.ok(
      home.indexOf('<CastStillSection castName={character.name} />') > 0 &&
        home.indexOf('<CastStillSection castName={character.name} />') <
          home.indexOf('<CharacterMediaSection'),
      'expected CastStillSection above CharacterMediaSection in Film & media'
    );
    const roster = fs.readFileSync('src/components/CharacterCastRoster.tsx', 'utf8');
    assert.match(roster, /<CastStillSection castPicker \/>/);
  });

  it('keeps /characters?make=still on the desk page on phones while /characters still goes to /m', () => {
    assert.equal(
      phoneViewRedirect({
        pathname: '/characters',
        search: '?make=still',
        userAgent: IPHONE_UA,
        viewCookie: null,
      }),
      null
    );
    assert.equal(
      phoneViewRedirect({
        pathname: '/characters',
        search: '?make=still&mode=duo',
        userAgent: IPHONE_UA,
        viewCookie: null,
      }),
      null
    );
    assert.notEqual(
      phoneViewRedirect({
        pathname: '/characters',
        search: '',
        userAgent: IPHONE_UA,
        viewCookie: null,
      }),
      null
    );
  });
});
