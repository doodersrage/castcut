import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const report = (extra: Record<string, unknown> = {}) =>
  ({
    prompt: 'Edit Image 1: she wears a black romper',
    drawnPeople: 1,
    slot: { id: 'evening', label: 'Evening', sceneHints: 'stirring a pot', wardrobeId: 'kit-romper' },
    toolSettings: { dayMood: 'everyday' },
    character: { id: 'c', name: 'Mara', marks: [{ id: 'm1', what: 'round glasses', where: 'face' }] },
    leadNoun: 'woman',
    plate: { filename: 'mara-plate.png' },
    wardrobeLabel: () => 'Black romper',
    ...extra,
  }) as never;
const io = { loadBlob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) };

describe('a run’s take checked on the server (Phase 3, step 7)', () => {
  it('alone on an Everyday day: outfit, face and marks, as the page checks them', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    const asked: string[] = [];
    const checks = await checkServerTake({
      imageUrl: '/api/comfyui/view?filename=t.png&type=output',
      report: report(),
      shared: { sessionLlmEnabled: true } as never,
      comfyUrl: 'http://127.0.0.1:8188',
      io,
      outfitCheck: async input => {
        asked.push(`outfit:${input.outfit}:${input.wearer}`);
        return { match: false, seen: 'a red dress' } as never;
      },
      faceMatch: async input => {
        asked.push(`face:${input.referenceUrl}`);
        return { available: true, similarity: 0.31 } as never;
      },
      readMarks: async () => ({ glasses: false, tattoos: [] }),
    });
    assert.equal(asked[0], 'outfit:Black romper:woman');
    assert.match(asked[1]!, /^face:.*mara-plate\.png/);
    assert.equal(checks?.outfitMiss, 'a red dress');
    assert.equal(checks?.outfitChecked, true);
    assert.equal(checks?.face, 0.31);
    assert.equal(checks?.faceMiss, true);
    assert.ok(checks?.marksMissing, 'the glasses were not seen');
  });

  it('beside someone else: the outfit only (their face would be judged as hers)', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    let faced = false;
    const checks = await checkServerTake({
      imageUrl: '/api/comfyui/view?filename=t.png&type=output',
      report: report({ drawnPeople: 2, prompt: 'she cooks beside a tall man' }),
      shared: {} as never,
      comfyUrl: 'http://127.0.0.1:8188',
      io,
      outfitCheck: async () => ({ match: true, seen: 'a black romper' }) as never,
      faceMatch: async () => {
        faced = true;
        return { available: true, similarity: 0.9 } as never;
      },
    });
    assert.equal(faced, false);
    assert.equal(checks?.outfitChecked, true);
    assert.equal(checks?.outfitMiss, '');
  });

  it('no guide drawn, but the still says two women: not checked as hers alone (2026-11-21)', async () => {
    const { serverChecksPlan } = await import('./run-checks-server');
    const prompt =
      'POSE FIRST: the two people — Oriel and Librarian, the two of them together. Day photo: A woman and her girlfriend together, both fully clothed. She wears the outfit from the first image; her girlfriend wears a cream knit sweater and dark blue jeans.';
    const plan = serverChecksPlan(report({ drawnPeople: undefined, prompt }), false);
    assert.equal(plan.solo, false);
    assert.equal(plan.wearer, null);
    const alone = serverChecksPlan(report({ drawnPeople: undefined }), false);
    assert.equal(alone.solo, true);
    assert.equal(alone.wearer, 'woman');
  });

  it('two in frame with her side set: her face on her side, so a master with someone else in her place is redone', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    const asked: string[] = [];
    const duo = (similarity: number | null) =>
      checkServerTake({
        imageUrl: '/api/comfyui/view?filename=t.png&type=output',
        report: report({
          drawnPeople: 2,
          toolSettings: { dayMood: 'everyday', autoReviewStills: true },
          slot: { id: 'afternoon', label: '4A', sceneHints: 'the hardware store', poseLead: 'left' },
        }),
        shared: {} as never,
        comfyUrl: 'http://127.0.0.1:8188',
        io,
        faceMatch: async () => {
          asked.push('whole-picture');
          return { available: true, similarity: 0.9 } as never;
        },
        leadFaceMatch: async input => {
          asked.push(`faces:${input.referenceUrl}`);
          // Her side (left) reads `similarity`; the man on the right is no one she is.
          return similarity === null
            ? null
            : {
                leftmost: { similarity, distance: 1 - similarity },
                rightmost: { similarity: 0.05, distance: 0.95 },
              };
        },
      });
    const someoneElse = await duo(0.22);
    assert.equal(someoneElse?.faceMiss, true);
    assert.equal(someoneElse?.face, 0.22);
    assert.match(asked[0]!, /^faces:.*mara-plate\.png/);
    assert.equal(asked.length, 1, 'one reading for both sides');
    assert.ok(!asked.includes('whole-picture'), 'the whole-picture match would judge his face too');
    // Smaller in a shot of two: a good wide reads 0.37 (match.ts DUO_STILL_MIN_FACE_MATCH).
    assert.equal((await duo(0.37))?.faceMiss, false);
    // Unread (one face turned away): no verdict, not a miss.
    assert.equal((await duo(null))?.faceMiss, undefined);
  });

  it('her face on the other side: her, not a miss — across the scene’s kept side, a note (screen-sides.ts)', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    const duo = (screenSide?: 'left' | 'right') =>
      checkServerTake({
        imageUrl: '/api/comfyui/view?filename=t.png&type=output',
        report: report({
          drawnPeople: 2,
          toolSettings: { dayMood: 'everyday' },
          slot: { id: 'afternoon', label: '4B', sceneHints: 'at the counter', poseLead: 'left' },
        }),
        shared: {} as never,
        comfyUrl: 'http://127.0.0.1:8188',
        io,
        ...(screenSide ? { screenSide } : {}),
        leadFaceMatch: async () => ({
          leftmost: { similarity: 0.1, distance: 0.9 },
          rightmost: { similarity: 0.5, distance: 0.5 },
        }),
      });
    const first = await duo();
    assert.equal(first?.faceMiss, false);
    assert.equal(first?.faceSide, 'right');
    assert.equal(first?.crossesLine, undefined, 'no side kept yet: this one sets it');
    const later = await duo('left');
    assert.equal(later?.faceMiss, false);
    assert.equal(later?.crossesLine, true);
  });

  it('nothing could run (no vision model, no ComfyUI): unchecked, not passed', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    const checks = await checkServerTake({
      imageUrl: '/api/comfyui/view?filename=t.png&type=output',
      report: report({ character: { id: 'c', name: 'Mara' } }),
      shared: {} as never,
      comfyUrl: 'http://127.0.0.1:8188',
      io,
      outfitCheck: async () => {
        throw new Error('The outfit check needs a vision-capable LLM.');
      },
      faceMatch: async () => ({ available: false, reason: 'offline' }) as never,
    });
    assert.equal(checks, undefined);
  });
});

describe('the same room as the scene’s reference (still/room.ts, advisory)', () => {
  it('held against the scene’s room photo, else its first kept shot — never its own Scene', async () => {
    const { roomReferenceFor } = await import('./run-checks-server');
    const take = (id: string, extra = {}) => ({ id, imageUrl: `/${id}.png`, ...extra });
    const link = { scriptId: 'sc', sceneId: 'int-kitchen' };
    const run = { items: ['a', 'b', 'c', 'h', 'p', 'x', 'y', 'z'].map(sceneId => ({ sceneId })) };
    const tool = {
      run,
      scenes: [
        { id: 'a', keptTakeId: 'pa', takes: [take('pa', { tier: 'preview' })], fromScript: link },
        { id: 'b', keptTakeId: 'b1', takes: [take('b1')], fromScript: link },
        { id: 'c', keptTakeId: 'c1', takes: [take('c1')], fromScript: link },
        { id: 'loose', keptTakeId: 'l1', takes: [take('l1')] },
      ],
    };
    // A preview is no reference; the first kept final is.
    assert.equal(roomReferenceFor(tool, 'c'), '/b1.png');
    assert.equal(roomReferenceFor(tool, 'b'), '/c1.png');
    assert.equal(roomReferenceFor(tool, 'loose'), null);
    // One room a scene: its photo.
    assert.match(
      roomReferenceFor({ ...tool, scriptRooms: { 'sc|int-kitchen': 'room.png' } }, 'c') ?? '',
      /room\.png/
    );
    // A shot still linked to another place's scene (s22's hotel shots on the park): no reference,
    // and never anyone's.
    const park = { scriptId: 'sc', sceneId: 'ext-park-day' };
    const linked = {
      run,
      scenes: [
        { id: 'h', keptTakeId: 'h1', takes: [take('h1')], fromScript: park, slot: { location: 'dim hotel suite' } },
        { id: 'p', keptTakeId: 'p1', takes: [take('p1')], fromScript: park, slot: { location: 'park, outdoors' } },
      ],
    };
    assert.equal(roomReferenceFor(linked, 'h'), null);
    assert.equal(roomReferenceFor(linked, 'p'), null);
    // A close-up is not held against the room, nor anyone's reference.
    const kitchen = { scriptId: 'sc', sceneId: 'int-kitchen' };
    const close = {
      run,
      scenes: [
        { id: 'x', keptTakeId: 'x1', takes: [take('x1')], fromScript: kitchen, slot: { poseCamera: { shot: 'head' } } },
        { id: 'y', keptTakeId: 'y1', takes: [take('y1')], fromScript: kitchen, slot: { poseCamera: { shot: 'waist' } } },
        { id: 'z', keptTakeId: 'z1', takes: [take('z1')], fromScript: kitchen },
      ],
      scriptRooms: {},
    };
    assert.equal(roomReferenceFor(close, 'x'), null);
    assert.equal(roomReferenceFor(close, 'z'), '/y1.png');
  });

  it('only a shot of the same Short: its run’s first, else one its script has now — never an earlier Short’s', async () => {
    const { roomReferenceOf } = await import('./run-checks-server');
    const shot = (id: string, shotId: string, kept = true) => ({
      id,
      ...(kept ? { keptTakeId: `${id}-t` } : {}),
      takes: [{ id: `${id}-t`, imageUrl: `/${id}.png` }],
      fromScript: { scriptId: 'sc', sceneId: 'int-kitchen', shotId },
    });
    // An earlier Short's Shots stay on the script, first in the list: a card, and a shot whose id
    // the script gave out again.
    const earlier = [shot('card', 'int-kitchen-card'), shot('old', 'k~1')];
    const script = {
      shots: [
        { id: 'k~1', madeSceneId: 'one' },
        { id: 'k~2', madeSceneId: 'two' },
        { id: 'k~3', madeSceneId: 'three' },
      ],
    };
    const scriptOf = (id: string) => (id === 'sc' ? script : null);
    const tool = (keptOne: boolean, run: string[]) => ({
      scenes: [...earlier, shot('three', 'k~3'), shot('one', 'k~1', keptOne), shot('two', 'k~2')],
      run: { items: run.map(sceneId => ({ sceneId })) },
    });
    // The run's own shot goes before another of the script.
    assert.deepEqual(roomReferenceOf(tool(true, ['one', 'two']), 'two', scriptOf), { url: '/one.png' });
    // The first of its scene in the run: the script's other shot, else nothing — said as such.
    assert.deepEqual(roomReferenceOf(tool(false, ['one']), 'one', scriptOf), { url: '/three.png' });
    assert.equal(roomReferenceOf(tool(false, ['one']), 'one'), 'none');
    // Made on its own, outside the run.
    assert.deepEqual(roomReferenceOf(tool(true, []), 'two', scriptOf), { url: '/three.png' });
    // An earlier Short's own shot isn't compared with this one's.
    assert.equal(roomReferenceOf(tool(true, ['one', 'two']), 'old', scriptOf), 'none');
    // A script saved before it named its Shots: by the shot's id.
    assert.deepEqual(
      roomReferenceOf(tool(true, []), 'two', () => ({ shots: [{ id: 'k~2' }, { id: 'k~3' }] })),
      { url: '/three.png' }
    );
  });

  it('the script’s shots as the server keeps them, by account; a script it hasn’t is none', async () => {
    const { roomScriptsOf } = await import('./run-checks-server');
    const { writeSceneScript } = await import('../sqlite/scene-scripts');
    const shots = [{ id: 'k~1', madeSceneId: 'one' }];
    writeSceneScript('user:alice', {
      id: 'room-script',
      castId: 'c',
      name: 'Script',
      source: 'INT. KITCHEN - DAY',
      shots,
      createdAt: 1,
      updatedAt: 1,
    });
    assert.deepEqual(roomScriptsOf('user:alice')('room-script'), { shots });
    assert.equal(roomScriptsOf('user:bob')('room-script'), null);
  });

  it('a different room is said on the take; the same room clears it; no reference, no question', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    const base = {
      imageUrl: '/api/comfyui/view?filename=t.png&type=output',
      report: report({ drawnPeople: 2, prompt: 'she cooks beside a tall man' }),
      shared: {} as never,
      comfyUrl: 'http://127.0.0.1:8188',
      io,
      outfitCheck: async () => ({ match: true, seen: 'a black romper' }) as never,
    };
    const asked: string[] = [];
    const other = await checkServerTake({
      ...base,
      roomReferenceUrl: '/first.png',
      sameRoom: async input => {
        asked.push(input.referenceUrl);
        return { same: false, note: 'white cabinets, not black' };
      },
    });
    assert.deepEqual(asked, ['/first.png']);
    assert.equal(other?.roomMiss, 'white cabinets, not black');
    const same = await checkServerTake({
      ...base,
      roomReferenceUrl: '/first.png',
      sameRoom: async () => ({ same: true, note: 'identical' }),
    });
    assert.equal(same?.roomMiss, '');
    const none = await checkServerTake({
      ...base,
      roomReferenceUrl: null,
      sameRoom: async () => {
        throw new Error('not asked');
      },
    });
    assert.equal(none?.roomMiss, undefined);
  });
});

describe('her marks repaired on the server, before the take is filed', () => {
  const edit = (results: string[]) => {
    const sent: Array<{ prompt: string; input: unknown; rating: unknown }> = [];
    return {
      sent,
      edit: {
        send: async (prompt: string, _a?: null, _b?: undefined, options?: Record<string, unknown>) => {
          sent.push({ prompt, input: options?.inputImageUrl, rating: options?.rating });
          return `fix-${sent.length}`;
        },
        wait: async (ids: string[]) => ids.map(id => ({ promptId: id }) as never),
        resultUrl: (entry: { promptId?: string }) =>
          `/api/comfyui/view?filename=${entry.promptId}.png&type=output`,
      },
      results,
    };
  };

  it('missing glasses: one pass puts them on; the repaired still is kept, nothing left to flag', async () => {
    const { repairServerMarks } = await import('./run-checks-server');
    const fake = edit([]);
    let read = 0;
    const outcome = await repairServerMarks({
      imageUrl: '/api/comfyui/view?filename=t.png&type=output',
      report: report({ edit: fake.edit }),
      shared: {} as never,
      io,
      model: 'qwen-edit',
      readMarks: async () => {
        read += 1;
        return { glasses: read > 1, tattoos: [] };
      },
    });
    assert.equal(fake.sent.length, 1);
    assert.match(fake.sent[0]!.prompt, /round glasses/);
    assert.equal(fake.sent[0]!.input, '/api/comfyui/view?filename=t.png&type=output');
    assert.equal(outcome?.imageUrl, '/api/comfyui/view?filename=fix-1.png&type=output');
    assert.equal(outcome?.marksMissing, '');
    assert.equal(outcome?.note, 'marks repaired');
  });

  for (const dayMood of ['everyday', 'suggestive', 'intimate']) {
    it(`the repair is sent with the mood of its take (${dayMood})`, async () => {
      const { repairServerMarks } = await import('./run-checks-server');
      const fake = edit([]);
      await repairServerMarks({
        imageUrl: '/t.png',
        report: report({ edit: fake.edit, drawnPeople: 1, toolSettings: { dayMood } }),
        shared: {} as never,
        io,
        readMarks: async () => ({ glasses: false, tattoos: [] }),
      });
      assert.ok(fake.sent.length > 0);
      assert.deepEqual([...new Set(fake.sent.map(job => job.rating))], [dayMood]);
    });
  }

  it("a take the adult check looks at next: its marks read on the server's own LLM only (2026-12-08)", async () => {
    const { repairServerMarks } = await import('./run-checks-server');
    const shared = {
      sessionLlmProvider: 'openrouter',
      sessionLlmApiKey: 'sk-page-key',
      sessionLlmVisionModel: 'page/vision-model',
    } as never;
    const seen: unknown[] = [];
    const readMarks = async (options: { llm?: unknown }) => {
      seen.push(options.llm);
      return { glasses: true, tattoos: [] };
    };
    const base = { imageUrl: '/t.png', report: report(), shared, io, readMarks };
    await repairServerMarks({ ...base, serverLlmOnly: true });
    await repairServerMarks(base);
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[0], {}, 'no provider, key or model from the page');
    // Not held: a run keeps no key, so its checks ask the server's LLM too (audit B7).
    assert.deepEqual(seen[1], {}, 'the server’s LLM, not OpenRouter');
  });

  it('a repair that never takes: two passes, the still unchanged, the miss recorded', async () => {
    const { repairServerMarks } = await import('./run-checks-server');
    const fake = edit([]);
    const outcome = await repairServerMarks({
      imageUrl: '/t.png',
      report: report({ edit: fake.edit }),
      shared: {} as never,
      io,
      readMarks: async () => ({ glasses: false, tattoos: [{ where: 'neck', what: 'a star' }] }) as never,
    });
    assert.equal(fake.sent.length, 2, 'two passes at most');
    // The second pass works on the first (no worse), the still stays as the last kept pass.
    assert.ok(outcome?.marksMissing);
    assert.equal(fake.sent[1]!.input, '/api/comfyui/view?filename=fix-1.png&type=output');
  });

  it('right as it landed, off, alone in frame only, or no edit queue: nothing queued', async () => {
    const { repairServerMarks } = await import('./run-checks-server');
    const fake = edit([]);
    const right = await repairServerMarks({
      imageUrl: '/t.png',
      report: report({ edit: fake.edit }),
      shared: {} as never,
      io,
      readMarks: async () => ({ glasses: true, tattoos: [] }),
    });
    assert.deepEqual(right, { marksMissing: '', note: 'her marks look right' });
    const off = await repairServerMarks({
      imageUrl: '/t.png',
      report: report({ edit: fake.edit, toolSettings: { dayMood: 'everyday', checkMarks: false } }),
      shared: {} as never,
      io,
      readMarks: async () => ({ glasses: false, tattoos: [] }),
    });
    assert.equal(off, null);
    const duo = await repairServerMarks({
      imageUrl: '/t.png',
      report: report({ edit: fake.edit, drawnPeople: 2 }),
      shared: {} as never,
      io,
      readMarks: async () => ({ glasses: false, tattoos: [] }),
    });
    assert.equal(duo, null);
    const noQueue = await repairServerMarks({
      imageUrl: '/t.png',
      report: report(),
      shared: {} as never,
      io,
      readMarks: async () => ({ glasses: false, tattoos: [] }),
    });
    assert.ok(noQueue?.marksMissing, 'picked up after a restart: recorded, not repaired');
    assert.equal(fake.sent.length, 0);
  });
});

describe('a check that couldn’t run is unchecked, with why — never a pass', () => {
  const busy = () => {
    const error = new Error('The LLM is busy handling other requests.');
    error.name = 'LlmBusyError';
    return error;
  };

  it('the room and her marks, failing with the LLM busy: unchecked "busy", no verdict', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    const checks = await checkServerTake({
      imageUrl: '/api/comfyui/view?filename=t.png&type=output',
      report: report(),
      shared: { sessionLlmEnabled: true } as never,
      comfyUrl: 'http://127.0.0.1:8188',
      io,
      roomReferenceUrl: '/first.png',
      sameRoom: async () => {
        throw busy();
      },
      outfitCheck: async () => ({ match: true, seen: 'a black romper' }) as never,
      faceMatch: async () => ({ available: true, similarity: 0.8 }) as never,
      readMarks: async () => {
        throw busy();
      },
    });
    assert.equal(checks?.roomMiss, undefined, 'not read as the same room');
    assert.equal(checks?.marksMissing, undefined);
    assert.deepEqual(
      checks?.unchecked?.map(entry => [entry.check, entry.reason]),
      [
        ['room', 'busy'],
        ['marks', 'busy'],
      ]
    );
    // The room check answering why it couldn't look (no vision model): said as that.
    const novision = await checkServerTake({
      imageUrl: '/api/comfyui/view?filename=t.png&type=output',
      report: report({ drawnPeople: 2, prompt: 'she cooks beside a tall man' }),
      shared: {} as never,
      comfyUrl: 'http://127.0.0.1:8188',
      io,
      roomReferenceUrl: '/first.png',
      sameRoom: async () => ({ unchecked: 'novision' }),
      outfitCheck: async () => ({ match: true, seen: 'a black romper' }) as never,
    });
    assert.deepEqual(
      novision?.unchecked?.map(entry => [entry.check, entry.reason]),
      [['room', 'novision']]
    );
  });

  it('the marks repair that can’t read her: unchecked "busy", nothing queued', async () => {
    const { repairServerMarks } = await import('./run-checks-server');
    let sent = 0;
    const outcome = await repairServerMarks({
      imageUrl: '/t.png',
      report: report({
        edit: {
          send: async () => {
            sent += 1;
            return 'x';
          },
        },
      }),
      shared: {} as never,
      io,
      readMarks: async () => {
        throw busy();
      },
    });
    assert.equal(outcome && 'unchecked' in outcome ? outcome.unchecked : null, 'busy');
    assert.equal(outcome?.marksMissing, undefined, 'never "her marks look right"');
    assert.equal(sent, 0);
    // The marks check's own words for no vision model.
    const none = await repairServerMarks({
      imageUrl: '/t.png',
      report: report(),
      shared: {} as never,
      io,
      readMarks: async () => {
        throw new Error('The marks check needs a vision model on the LLM server.');
      },
    });
    assert.equal(none && 'unchecked' in none ? none.unchecked : null, 'novision');
  });
});

/** The review-set harness's hook (#111): what the checks saw that the take doesn't keep. */
describe('the review-set record (#111): nothing new on the take', () => {
  const base = {
    imageUrl: '/api/comfyui/view?filename=t.png&type=output',
    shared: {} as never,
    comfyUrl: 'http://127.0.0.1:8188',
    io,
    readMarks: async () => ({ glasses: true, tattoos: [] }),
  };

  it('a passing outfit: its description recorded (the take keeps only outfitMiss "")', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    const notes: unknown[] = [];
    const checks = await checkServerTake({
      ...base,
      report: report(),
      outfitCheck: async () => ({ match: true, seen: 'black romper, white sneakers' }),
      faceMatch: async () => ({ available: true, similarity: 0.8 }) as never,
      record: note => notes.push(note),
    });
    assert.equal(checks?.outfitMiss, '');
    assert.ok(!JSON.stringify(checks).includes('white sneakers'), 'not stored on the take');
    assert.deepEqual(notes, [
      {
        outfit: {
          planned: 'Black romper',
          state: 'pass',
          seen: 'black romper, white sneakers',
          source: 'after-check',
        },
      },
      { marks: 'pass' },
    ]);
  });

  it('Auto-review on: the outfit described for the record only; its verdict never reaches the take', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    const notes: Array<Record<string, unknown>> = [];
    const checks = await checkServerTake({
      ...base,
      report: report({ toolSettings: { dayMood: 'everyday', autoReviewStills: true } }),
      outfitCheck: async () => ({ match: false, seen: 'white coveralls' }),
      faceMatch: async () => ({ available: true, similarity: 0.8 }) as never,
      record: note => notes.push(note),
    });
    assert.equal(checks?.outfitMiss, undefined, 'Auto-review judges the outfit, not this');
    assert.equal(checks?.outfitChecked, undefined);
    assert.deepEqual(notes[0], {
      outfit: { planned: 'Black romper', state: 'miss', seen: 'white coveralls', source: 'record-only' },
    });
  });

  it('Auto-review on, no harness: nothing extra is asked (every install’s run)', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    let asked = 0;
    await checkServerTake({
      ...base,
      report: report({ toolSettings: { dayMood: 'everyday', autoReviewStills: true } }),
      outfitCheck: async () => {
        asked += 1;
        return { match: true, seen: 'black romper' };
      },
      faceMatch: async () => ({ available: true, similarity: 0.8 }) as never,
    });
    assert.equal(asked, 0);
  });

  it('the outfit check and the face match that couldn’t run: recorded as could not check', async () => {
    const { checkServerTake } = await import('./run-checks-server');
    const notes: unknown[] = [];
    const checks = await checkServerTake({
      ...base,
      report: report({ character: { id: 'c', name: 'Mara' } }),
      outfitCheck: async () => {
        throw new Error('The outfit check needs a vision-capable LLM.');
      },
      faceMatch: async () => ({ available: false, reason: 'offline' }) as never,
      record: note => notes.push(note),
    });
    assert.equal(checks, undefined, 'the take shows nothing, as before');
    assert.deepEqual(notes, [
      { outfit: { planned: 'Black romper', state: 'could-not-check', source: 'after-check' } },
      { face: 'could-not-check' },
    ]);
  });
});

// Castcut nodes review (2026-12-21, item 3): one probe already holds both faces of a still of
// two, each with its x — the other side is read from it, not staged and probed again.
describe('her face on a still of two: one probe for both sides', () => {
  const COMFY = 'http://127.0.0.1:9';
  /** A stand-in ComfyUI with the Castcut pack, its probe answering `faces`; counts the calls. */
  const withFakeComfy = async <T,>(
    faces: Array<{ x: number; distance: number }>,
    run: () => Promise<T>
  ) => {
    const previousComfy = process.env.COMFYUI_API_URL;
    process.env.COMFYUI_API_URL = COMFY;
    const calls = { stage: 0, probe: 0 };
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = new URL(String(url));
      if (target.pathname === '/castcut/info') {
        return Response.json({
          version: '1.11.0',
          routes: ['analyze', 'stage'],
          analyze: { faceAnalysis: true, ops: ['face-distance', 'face-boxes', 'face-probe'] },
        });
      }
      if (target.pathname === '/view' && init?.method !== 'HEAD') {
        return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } });
      }
      if (target.pathname === '/upload/image') {
        calls.stage += 1;
        return Response.json({ name: `lead-face-check-${calls.stage}.png`, subfolder: '' });
      }
      if (target.pathname === '/castcut/analyze') {
        const body = JSON.parse(String(init?.body)) as { op?: string };
        assert.equal(body.op, 'face-probe');
        calls.probe += 1;
        return Response.json({ faces });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
    // Named by content: a copy an earlier test sent is sent again.
    const { forgetKnownComfyInputs } = await import('../comfyui/comfy-input-upload-server');
    forgetKnownComfyInputs();
    try {
      return { result: await run(), calls };
    } finally {
      globalThis.fetch = original;
      if (previousComfy === undefined) delete process.env.COMFYUI_API_URL;
      else process.env.COMFYUI_API_URL = previousComfy;
    }
  };
  const duoTake = (record?: (note: unknown) => void) =>
    import('./run-checks-server').then(({ checkServerTake }) =>
      checkServerTake({
        imageUrl: '/api/comfyui/view?filename=duo-t.png&type=output',
        report: report({
          drawnPeople: 2,
          toolSettings: { dayMood: 'everyday' },
          slot: { id: 'afternoon', label: '4C', sceneHints: 'at the counter', poseLead: 'left' },
        }),
        shared: {} as never,
        comfyUrl: COMFY,
        io,
        screenSide: 'left',
        ...(record ? { record } : {}),
      })
    );

  it('her side misses: the other side is read from the same probe, nothing staged again', async () => {
    // Someone else on her side (left), her face on the right.
    const { result: checks, calls } = await withFakeComfy(
      [
        { x: 820, distance: 0.42 },
        { x: 210, distance: 0.93 },
      ],
      () => duoTake()
    );
    assert.equal(checks?.faceMiss, false, 'her face, read on the right');
    assert.equal(checks?.faceSide, 'right');
    assert.equal(checks?.crossesLine, true);
    assert.deepEqual(calls, { stage: 1, probe: 1 }, 'the still staged and probed once');
  });

  it('one face read: could not check, as before — no verdict, no second probe', async () => {
    const notes: unknown[] = [];
    const { result: checks, calls } = await withFakeComfy([{ x: 500, distance: 0.9 }], () =>
      duoTake(note => notes.push(note))
    );
    assert.equal(checks?.faceMiss, undefined);
    assert.equal(checks?.face, undefined);
    assert.deepEqual(notes, [{ face: 'could-not-check' }]);
    assert.deepEqual(calls, { stage: 1, probe: 1 });
  });
});
