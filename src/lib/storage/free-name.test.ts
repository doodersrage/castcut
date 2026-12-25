import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findSaved, freeName, sameContent } from './free-name';

describe('freeName: a used name gets the next free number (#765)', () => {
  it('keeps a free name as typed, without the spaces around it', () => {
    assert.equal(freeName([], '  Gym day ', 40), 'Gym day');
    assert.equal(freeName(['Gym', 'Gym days'], 'Gym day', 40), 'Gym day');
  });

  it('numbers from 2, ignores capitals, and keeps the name as typed', () => {
    assert.equal(freeName(['Gym day'], 'Gym day', 40), 'Gym day 2');
    assert.equal(freeName(['Gym day', 'GYM DAY 2'], 'gym DAY', 40), 'gym DAY 3');
  });

  it('takes the first free number, also in a gap', () => {
    assert.equal(freeName(['Gym day', 'Gym day 3'], 'Gym day', 40), 'Gym day 2');
    assert.equal(freeName(['Gym day 2'], 'Gym day', 40), 'Gym day');
  });

  it('a name that already ends in a number gets one of its own', () => {
    assert.equal(freeName(['Take 2'], 'Take 2', 40), 'Take 2 2');
    assert.equal(freeName(['Take 2', 'Take 2 2'], 'Take 2', 40), 'Take 2 3');
  });

  it('keeps the number inside the length limit, also when it grows', () => {
    const long = 'x'.repeat(45);
    const used: string[] = [];
    for (let i = 0; i < 12; i += 1) used.push(freeName(used, long, 40));
    assert.equal(used[0], 'x'.repeat(40));
    assert.equal(used[1], `${'x'.repeat(38)} 2`);
    assert.equal(used[11], `${'x'.repeat(37)} 12`);
    assert.equal(new Set(used).size, 12);
    assert.ok(used.every(name => name.length <= 40));
    // The cut falls on a space: no double space before the number.
    assert.equal(freeName(['abcd efgh'], 'abcd efgh', 7), 'abcd ef');
    assert.equal(freeName(['abcd ef'], 'abcd ef', 7), 'abcd 2');
  });

  it('never keeps half an emoji at the limit', () => {
    assert.equal(freeName([], 'abc🙂', 4), 'abc');
    assert.equal(freeName([], 'abc🙂', 5), 'abc🙂');
    assert.equal(freeName(['abc🙂'], 'abc🙂', 6), 'abc 2');
  });
});

describe('findSaved: the entry that is there already', () => {
  const find = (names: string[], name: string, same = names.at(-1)!) =>
    findSaved(
      names.map(entry => ({ name: entry })),
      name,
      40,
      entry => entry.name === same
    )?.name;

  it('knows the name and its own numbers, in any capitals and at full length', () => {
    assert.equal(find(['gym day'], 'Gym day'), 'gym day');
    assert.equal(find(['gym day', 'GYM DAY 12'], 'Gym day'), 'GYM DAY 12');
    const long = 'x'.repeat(40);
    assert.ok(find([long, freeName([long], long, 40)], long));
  });

  it('a numbered one counts only while the name itself is taken', () => {
    assert.equal(find(['Take 2'], 'Take'), undefined);
    assert.equal(find(['Take', 'Take 2'], 'Take'), 'Take 2');
  });

  it('is not one of another name, nor one that holds something else', () => {
    for (const other of ['Gym', 'Gym day x', 'Gym day2', 'Gym day 1', 'Gym day 02', 'My Gym day 2']) {
      assert.equal(find(['Gym day', other], 'Gym day'), undefined, other);
    }
    assert.equal(find(['Gym day'], 'Gym day', 'none'), undefined);
  });
});

describe('sameContent', () => {
  it('ignores ids and rounding, and sees any other difference', () => {
    const one = { beats: [{ id: 'a', x: 0.9985278245097984, move: 'wave' }] };
    assert.ok(sameContent(one, { beats: [{ id: 'b', x: 0.9985278245097985, move: 'wave' }] }));
    assert.equal(sameContent(one, { beats: [{ id: 'a', x: 0.9986, move: 'wave' }] }), false);
    assert.equal(sameContent(one, { beats: [{ ...one.beats[0], move: 'nod' }] }), false);
    assert.equal(sameContent(one, { beats: [...one.beats, ...one.beats] }), false);
  });
});
