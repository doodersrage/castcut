import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getClothingSelectOptions, isMisfitKit, pickRandomCharacterOutfit } from './clothing-catalog';
import { WARDROBE_CATEGORIES } from './clothing-catalog-fields';
import { kitFabric, kitFabricFits, kitShown } from './fabric-fit';
import { kitIdsIn } from './your-kits';
import { listCatalogClothing } from '../search/catalog-index';

/** The fabric table (Outfit brief item 1, 2026-12-03). */
describe('a kit’s fabric against its garment', () => {
  it('reads the fabric the name gives first — "selvedge denim" before "denim"', () => {
    assert.deepEqual(kitFabric('navy gore-tex bias-cut silk slip'), { fabric: 'gore-tex', garment: 'bias-cut silk slip' });
    assert.equal(kitFabric('smoke selvedge denim slip petticoat')?.fabric, 'selvedge denim');
    assert.equal(kitFabric('ash rib knit tank')?.fabric, 'rib knit');
    assert.equal(kitFabric('peach baggy jeans'), null);
  });

  it('hides the mechanical crossings the brief names; a garment with no fabric word always fits', () => {
    assert.equal(kitFabricFits({ category: 'intimate', label: 'navy gore-tex bias-cut silk slip' }), false);
    assert.equal(kitFabricFits({ category: 'swimwear', label: 'cobalt shearling rash guard top with swim trunks' }), false);
    assert.equal(kitFabricFits({ category: 'underwear', label: 'smoke selvedge denim slip petticoat' }), false);
    assert.equal(kitFabricFits({ category: 'formalwear', label: 'wide-leg black fleece formal trouser suit' }), false);
    assert.equal(kitFabricFits({ category: 'outerwear', label: 'pine sequin long puffer parka' }), false);
    assert.equal(kitFabricFits({ category: 'bottom', label: 'peach baggy jeans' }), true);
    assert.equal(kitFabricFits({ category: 'outfit', label: 'relaxed-fit lavender slip dress' }), true);
  });

  it('keeps what is real: a lace bikini, a lace cape, a silk slip, a wool coat', () => {
    assert.equal(kitFabricFits({ category: 'swimwear', label: 'stone lace bandeau bikini set' }), true);
    assert.equal(kitFabricFits({ category: 'swimwear', label: 'beige linen cover-up over swimsuit' }), true);
    assert.equal(kitFabricFits({ category: 'outerwear', label: 'maroon lace cape' }), true);
    assert.equal(kitFabricFits({ category: 'underwear', label: 'ivory silk slip petticoat' }), true);
    assert.equal(kitFabricFits({ category: 'outerwear', label: 'camel wool overcoat' }), true);
    // A rain jacket of silk is out; of nylon, in.
    assert.equal(kitFabricFits({ category: 'outerwear', label: 'navy silk rain jacket' }), false);
    assert.equal(kitFabricFits({ category: 'outerwear', label: 'navy nylon rain jacket' }), true);
  });

  it('yours stays offered whatever the table says', () => {
    const slip = { id: 'intimate-navy-gore-tex-bias-cut-silk-slip', category: 'intimate', label: 'navy gore-tex bias-cut silk slip' };
    assert.equal(kitShown(slip, new Set()), false);
    assert.equal(kitShown(slip, new Set([slip.id])), true);
  });
});

describe('in the app', () => {
  it('the pickers’ options flag the misfits; random outfits never draw one', () => {
    const options = getClothingSelectOptions(WARDROBE_CATEGORIES).filter(option => option.value);
    const flagged = options.filter(option => option.misfit);
    assert.ok(flagged.length > 3000 && flagged.length < 3600, `${flagged.length} hidden`);
    assert.ok(flagged.every(option => isMisfitKit(option.value)));
    for (let i = 0; i < 300; i += 1) {
      const picked = pickRandomCharacterOutfit({ gender: 'any', contexts: ['casual'] });
      assert.equal(isMisfitKit(picked.wardrobeId ?? undefined), false, picked.wardrobeId ?? '');
    }
  });

  it('search lists no misfit; asked for by id, one still resolves', () => {
    const slip = 'intimate-navy-gore-tex-bias-cut-silk-slip';
    assert.equal(listCatalogClothing({ query: 'gore-tex bias-cut silk slip' }).some(entry => entry.id === slip), false);
    assert.deepEqual(listCatalogClothing({ ids: [slip] }).map(entry => entry.id), [slip]);
  });

  it('yours: any kit id kept anywhere in a stored value', () => {
    const stored = {
      tools: { fitting: { favoriteKitIds: ['top-ash-rib-knit-tank'] }, day: { slots: [{ wardrobeId: 'intimate-navy-gore-tex-bias-cut-silk-slip' }] } },
      characters: [{ wardrobe: [{ key: 'swimwear-cobalt-shearling-rash-guard-top-with-swim-trunks' }] }],
    };
    const ids = kitIdsIn(stored);
    for (const id of ['top-ash-rib-knit-tank', 'intimate-navy-gore-tex-bias-cut-silk-slip', 'swimwear-cobalt-shearling-rash-guard-top-with-swim-trunks']) {
      assert.ok(ids.has(id), id);
    }
  });
});
