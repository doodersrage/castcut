import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lossQuestion } from '@/lib/app/loss-question';
import {
  applyDayTemplate,
  deleteDayTemplateQuestion,
  deletedDayTemplateNotice,
  normalizeDayTemplates,
  stampedAfterDeletion,
  templateFromDay,
  withDayTemplateBack,
} from './day-templates';
import { daySlotsForLength } from './planner';

describe('Day templates', () => {
  const slots = [
    { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee', wardrobeId: 'kit-1', lighting: 'window' },
    { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'meets a friend', line: 'Hi!' },
  ];

  it('keeps the plan, never the outfit', () => {
    const template = templateFromDay({ name: ' Coffee day ', slots: slots as never, dayMood: 'everyday', id: 't', now: 1 });
    assert.equal(template.name, 'Coffee day');
    assert.deepEqual(template.slots[0], { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee', lighting: 'window' });
    assert.equal(template.dayMood, 'everyday');
  });

  it('puts the plan on the day’s slots, keeping each slot’s own outfit', () => {
    const template = templateFromDay({ name: 'x', slots: slots as never, id: 't' });
    const today = [
      { id: 'morning', label: 'Morning', location: 'office', sceneHints: 'types', wardrobeId: 'kit-9' },
      { id: 'afternoon', label: 'Afternoon', location: 'park' },
    ];
    const next = applyDayTemplate(today as never, template);
    assert.deepEqual(next.map(slot => slot.id), ['morning', 'evening']);
    assert.equal(next[0]!.location, 'kitchen');
    assert.equal(next[0]!.wardrobeId, 'kit-9');
    assert.equal(next[1]!.line, 'Hi!');
    assert.equal(normalizeDayTemplates([{ id: 'a', name: 'b', slots: [] }, 'junk']).length, 0);
  });
});

describe('a template of a long Day (2026-11-06: 2–12 moments)', () => {
  it('keeps every one of nine moments, the third morning too, and lays them on a shorter Day', () => {
    const nine = daySlotsForLength(9).map((slot, index) => ({ ...slot, sceneHints: `beat ${index + 1}` }));
    const template = templateFromDay({ name: 'Long', slots: nine, now: 1 });
    assert.equal(template.slots.length, 9);
    assert.equal(normalizeDayTemplates([template]).length, 1);
    const onFour = applyDayTemplate(daySlotsForLength(4), template);
    assert.deepEqual(onFour.map(slot => slot.id), nine.map(slot => slot.id));
    assert.equal(onFour.find(slot => slot.id === 'morning-3')?.sceneHints, 'beat 3');
  });
});

describe('Short templates across devices (studio-extras dayTemplates)', () => {
  const t = (id: string, savedAt: number, extra: Record<string, unknown> = {}) => ({
    id,
    name: `Plan ${id}`,
    savedAt,
    slots: [{ id: 'morning', label: 'Morning', sceneHints: 'wakes up' }],
    ...extra,
  });
  const load = async () => (await import('../storage/record-list-sync')).withMergedRecordLists;

  it("templates kept only in this browser before they synced join the server's, none lost", async () => {
    const merge = await load();
    const merged = merge({ dayTemplates: [t('a', 1), t('b', 2)] } as never, {
      dayTemplates: [t('c', 3)],
    } as never) as { dayTemplates: Array<{ id: string }> };
    assert.deepEqual(merged.dayTemplates.map(entry => entry.id).sort(), ['a', 'b', 'c']);
  });

  it('the newest copy of a template wins, and a deletion travels', async () => {
    const merge = await load();
    const merged = merge(
      {
        dayTemplates: [t('a', 1, { name: 'Renamed', updatedAt: 9 })],
        recordTombstones: { dayTemplates: { b: 5 } },
      } as never,
      { dayTemplates: [t('a', 1), t('b', 2)] } as never
    ) as { dayTemplates: Array<{ id: string; name: string }> };
    assert.deepEqual(
      merged.dayTemplates.map(entry => [entry.id, entry.name]),
      [['a', 'Renamed']]
    );
  });

  it('a template saved after it was deleted elsewhere comes back', async () => {
    const merge = await load();
    const merged = merge({ dayTemplates: [t('b', 8)] } as never, {
      recordTombstones: { dayTemplates: { b: 5 } },
    } as never) as { dayTemplates: Array<{ id: string }> };
    assert.deepEqual(merged.dayTemplates.map(entry => entry.id), ['b']);
  });

  it('an old saved list (no edit stamps) still reads as it was', () => {
    const old = [t('a', 1), { id: 'bad' }, t('b', 2)];
    assert.deepEqual(normalizeDayTemplates(old).map(entry => entry.id), ['a', 'b']);
  });
});

describe('deleting a template (the delete rule)', () => {
  const make = (id: string) =>
    ({ ...templateFromDay({ name: id, slots: daySlotsForLength(2), dayMood: 'everyday' }), id });

  it('Undo puts it back where it was, once', () => {
    const [a, b, c] = [make('a'), make('b'), make('c')];
    const after = withDayTemplateBack([a, c], b, 1);
    assert.deepEqual(after.map(entry => entry.id), ['a', 'b', 'c']);
    assert.deepEqual(withDayTemplateBack(after, b, 1).map(entry => entry.id), ['a', 'b', 'c']);
    assert.deepEqual(withDayTemplateBack([], b, 5).map(entry => entry.id), ['b']);
  });

  it('names the template in the question and the notice', () => {
    assert.equal(lossQuestion(deleteDayTemplateQuestion('Beach day')).title, 'Delete the template “Beach day”?');
    assert.equal(deletedDayTemplateNotice('Beach day'), 'Deleted the template “Beach day”');
  });

  const sync = async () => import('../storage/record-list-sync');
  const idOf = (entry: Record<string, unknown>) => String(entry.id);

  for (const gap of [0, 5]) {
    it(`a deleted then restored template survives a merge with the server holding the deletion (Undo ${gap} ms later)`, async () => {
      const { mergeRecordList, recordListSpec, stampListChanges } = await sync();
      const [a, b, c] = [make('a'), make('b'), make('c')];
      const at = 1_000;
      const deleted = stampListChanges([a, b, c], [a, c], idOf, at);
      assert.deepEqual(deleted.removed, { b: at });
      const back = withDayTemplateBack(deleted.entries, b, 1);
      const restored = stampedAfterDeletion(
        stampListChanges(deleted.entries, back, idOf, at + gap).entries,
        'b',
        deleted.removed.b
      );
      // The server already has the deletion (pushed before Undo) and no copy of b.
      const merged = mergeRecordList(recordListSpec('dayTemplates'), deleted.entries, restored, deleted.removed);
      assert.deepEqual(merged.map(entry => entry.id).sort(), ['a', 'b', 'c']);
    });
  }

  it('restoring a template already in the list changes nothing', async () => {
    const { stampListChanges } = await sync();
    const list = [make('a'), { ...make('b'), updatedAt: 50 }, make('c')];
    const again = stampListChanges(list, withDayTemplateBack(list, list[1]!, 1), idOf, 900);
    assert.deepEqual(again.entries, list);
    assert.deepEqual(again.removed, {});
    assert.deepEqual(stampedAfterDeletion(again.entries, 'b', 10), list);
  });
});
