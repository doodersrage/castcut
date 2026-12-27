import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sceneWithoutPosition } from './scene-without-position';

describe('a scene without its position', () => {
  const rows: [string, string | null][] = [
    // Only the position goes; what is left is in the scene's words, whatever it is.
    [
      'reverse cowgirl on a partner, her green tartan skirt pushed up, a pearl necklace still on',
      'her green tartan skirt pushed up, a pearl necklace still on',
    ],
    ['She rides him in reverse cowgirl in a tabard', 'in a tabard'],
    ['In a tabard she straddles him on the couch', 'In a tabard on the couch'],
    ['She straddles him and lifts her veil', 'She lifts her veil'],
    ['her kaftan hiked up as she rides him hard', 'her kaftan hiked up'],
    [
      "A lampshade hat on, she straddles him, her grandmother's chatelaine at her waist",
      "A lampshade hat on, her grandmother's chatelaine at her waist",
    ],
    [
      'pressed against the wall by a partner in a boiler suit, chainmail glinting',
      'a partner in a boiler suit, chainmail glinting',
    ],
    ['bent over the desk, partner behind, candles lit', 'candles lit'],
    // Whose clothes they are stays with them; a place is nobody's.
    [
      'Bent over the desk in her grey blazer, the partner behind her in a blue shirt',
      'in her grey blazer, the partner in a blue shirt',
    ],
    ['reverse cowgirl on a partner in a tabard', 'a partner in a tabard'],
    ['her veil down as the man rides her wearing a kilt', 'her veil down, the man wearing a kilt'],
    ['partner behind in a kilt, candles lit', 'partner in a kilt, candles lit'],
    ['astride a partner dressed in chainmail', 'a partner dressed in chainmail'],
    ['straddling a partner in her grey blazer', 'in her grey blazer'],
    ['spooning with a partner in bed', 'in bed'],
    ['astride a partner in a leather armchair', 'in a leather armchair'],
    // A name that isn't the position.
    ['in cowgirl boots, riding him', 'in cowgirl boots'],
    ['dressed as a cowgirl, she kneels behind him', 'dressed as a cowgirl'],
    ['She sits back on her heels in a caftan', 'She sits back on her heels in a caftan'],
    // No position the code knows: kept.
    ['She hooks a knee over his arm in a smock', 'She hooks a knee over his arm in a smock'],
    ['She rides him, never taking off her tabard', 'never taking off her tabard'],
    ['alone, touching herself in a smock', 'in a smock'],
    // Nothing else said.
    ['She is in reverse cowgirl straddling a distinct adult partner.', null],
    ['69 with a partner', null],
    ['', null],
  ];
  for (const [scene, want] of rows) {
    it(scene || 'nothing', () => assert.equal(sceneWithoutPosition(scene), want));
  }

  it('takes a strap-on out only when asked', () => {
    const scene = 'in a tabard, strap-on hovering close to him';
    assert.equal(sceneWithoutPosition(scene, { strapOn: true }), 'in a tabard');
    assert.equal(sceneWithoutPosition(scene), scene);
  });
});
