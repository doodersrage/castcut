'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import ScriptBiblePanel from '@/components/day-planner/ScriptBiblePanel';
import ScriptWardrobePanel from '@/components/day-planner/ScriptWardrobePanel';
import {
  scriptChangedAt,
  setScriptBiblePatch,
  setScriptReadNotesPatch,
} from '@/lib/day/scene-scripts';
import ScriptReadPanel from '@/components/day-planner/ScriptReadPanel';
import TableReadPanel from '@/components/day-planner/TableReadPanel';
import ScriptCostPanel from '@/components/day-planner/ScriptCostPanel';
import { scriptMasterMarks } from '@/lib/day/scene-cost';
import { clipSecondsOn } from '@/lib/day/animatic-review';
import { resolveDayClipEngine } from '@/hooks/day-planner/useDayEndPose';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { typicalRenderMs } from '@/lib/queue/eta';
import { loadSettingsCache } from '@/lib/settings/cache';
import type { PlannedShot } from '@/lib/day/script-shots';
import { tableReadVoices } from '@/lib/day/table-read';
import { castVoiceIsBase, castVoiceOf } from '@/lib/cast/voice';
import ScriptSceneEditor from '@/components/day-planner/ScriptSceneEditor';
import UnsavedSceneTexts, {
  type UnsavedSceneText,
} from '@/components/day-planner/UnsavedSceneTexts';
import { openedScene, sceneSource, sceneToSave } from '@/lib/day/script-edit';
import { parseScript } from '@/lib/script/parse';
import { scriptBibleBeforeScene, scriptBibleForPrompt } from '@/lib/day/script-bible';
import { decideFinding, undecideFinding } from '@/lib/checks/finding-decisions';
import { coverageSummary } from '@/lib/day/script-coverage';
import type { ContinuityFinding } from '@/lib/checks/findings';
import SceneScriptReimport from '@/components/day-planner/SceneScriptReimport';
import SceneScriptShots from '@/components/day-planner/SceneScriptShots';
import ScriptStoryboard from '@/components/day-planner/ScriptStoryboard';
import { storyboard } from '@/lib/day/storyboard';
import { sceneTextOf } from '@/lib/day/episode-autopilot';
import { orphanedShots } from '@/lib/day/script-reimport';
import { requestShotDraft, scriptMoodIsAdult } from '@/lib/day/script-shots-llm';
import { shotIdsInUse, shotsForScene, withSceneShots } from '@/lib/day/script-shots';
import { scenesInUse } from '@/lib/day/script-pairing';
import {
  saveSceneText,
  saveScriptVersion,
  undoScriptVersion,
} from '@/lib/day/script-version-client';
import { Button, ButtonLink } from '@/components/ui/Button';
import { DangerAction } from '@/components/ui/clickables';
import {
  renameScriptPatch,
  setScriptCastPatch,
  setScriptPlacePatch,
  setScriptShotsPatch,
} from '@/lib/day/scene-scripts';

import { NamesAndPlaces, Reading } from '@/components/day-planner/SceneScriptParts';
import {
  storedScript,
  storedScripts,
  type SceneScriptsState,
} from '@/components/day-planner/useSceneScriptsState';

/**
 * The open script, read scene by scene: its name, its scenes and their shots, the writer's tools
 * (split out of SceneScripts.tsx; no behaviour change).
 */
export function SceneScriptReading({ s }: { s: SceneScriptsState }) {
  const {
    cast,
    cache,
    update,
    scenes,
    openScene,
    prepareRun,
    showStored,
    llmBody,
    runPanel,
    setOpenId,
    castName,
    castId,
    readAfterKeep,
    setReadAfterKeep,
    locations,
    adultAllowed,
    writeNext,
    reimporting,
    setReimporting,
    reimportText,
    setReimportText,
    fixingNote,
    fixError,
    reimportUndo,
    setReimportUndo,
    prepareNote,
    setPrepareNote,
    casting,
    board,
    setBoard,
    open,
    openParsed,
    madeSceneIds,
    orphans,
    coverage,
    remove,
    archive,
    saveAsFile,
    makeFromShot,
    makeCast,
    fixNote,
    prepare,
  } = s;
  // Typed text whose editor closed, kept while this page is open.
  const [unsaved, setUnsaved] = useState<readonly UnsavedSceneText[]>([]);
  const nextUnsaved = useRef(0);
  // The open script as stored now, for what comes after a wait (a draft, a question, an Undo).
  const nowOf = (id: string) => {
    const script = storedScript(id);
    return { shots: script?.shots, parsed: parseScript(script?.source ?? '') };
  };
  const orphansNow = (id: string) => orphanedShots(nowOf(id).shots, nowOf(id).parsed);
  // The lead's sex: a part not in the Cast reads in the other one (the table read).
  const leadSexRaw = cast.find(member => member.id === castId)?.sex;
  const leadSex = leadSexRaw === 'woman' || leadSexRaw === 'man' ? leadSexRaw : undefined;
  // Item 5: each covered scene's master and its cuts; what is done; this machine's times.
  const sceneById = useMemo(() => new Map(scenes.map(scene => [scene.id, scene])), [scenes]);
  const inUse = useMemo(
    () => (open ? scenesInUse(open, scenes) : new Set<string>()),
    [open, scenes]
  );
  const masters = useMemo(
    () =>
      scriptMasterMarks(open?.shots, shot =>
        Boolean(shot.madeSceneId && sceneById.get(shot.madeSceneId)?.fromDaySlot)
      ),
    [open?.shots, sceneById]
  );
  const shotDone = useCallback(
    (shot: PlannedShot) => Boolean(shot.madeSceneId && sceneById.get(shot.madeSceneId)?.keptTakeId),
    [sceneById]
  );
  const gallery = useMemo(() => loadComfyGallery(), []);
  const stillSec = useMemo(() => typicalRenderMs(gallery) / 1000, [gallery]);
  const mood = open?.mood;
  const clipSec = useCallback(
    (shot: PlannedShot) =>
      clipSecondsOn(
        resolveDayClipEngine({
          dayMood: mood,
          sharedModel: loadSettingsCache().shared.model,
          speaking: Boolean(shot.line),
        }),
        gallery
      ),
    [gallery, mood]
  );
  return (
    <>
      <UnsavedSceneTexts
        texts={unsaved}
        onDiscard={id => setUnsaved(texts => texts.filter(entry => entry.id !== id))}
      />
      {open && openParsed ? (
        <div className="mt-3 space-y-2" data-testid="script-reading">
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="Script name"
              className="min-w-[12rem] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-1 text-sm"
              defaultValue={open.name}
              key={open.id}
              data-testid="script-name"
              onBlur={event => {
                const patch = renameScriptPatch(cache, open.id, event.target.value);
                if (patch) update(patch);
              }}
            />
            <Button
              size="sm"
              variant={board ? 'secondary' : 'ghost'}
              aria-pressed={board}
              data-testid="script-board-toggle"
              title="See its planned shots as a board — each with its kept take, or a card"
              onClick={() => setBoard(value => !value)}
            >
              {board ? 'Script' : 'Storyboard'}
            </Button>
            {board && open.shots?.length ? (
              <ButtonLink
                size="sm"
                variant="ghost"
                href={`/cut?from=script&script=${encodeURIComponent(open.id)}`}
                data-testid="script-animatic"
              >
                Cut it as an animatic →
              </ButtonLink>
            ) : null}
            {/* The animatic with Read the lines (Script brief item 4): the table read as a film — each
                planned shot's line said over its card or kept take. */}
            {open.shots?.length ? (
              <ButtonLink
                size="sm"
                variant="ghost"
                href={`/cut?from=script&script=${encodeURIComponent(open.id)}&readLines=1`}
                data-testid="script-animatic-read"
              >
                Animatic with the lines read →
              </ButtonLink>
            ) : null}
            {prepareRun ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={!open.shots?.length}
                title="Make its planned shots into shots and list what a run would render — nothing renders yet"
                data-testid="script-prepare-run"
                onClick={() => prepare()}
              >
                Prepare a run…
              </Button>
            ) : null}
            <Button
              size="sm"
              variant={reimporting ? 'secondary' : 'ghost'}
              aria-pressed={reimporting}
              data-testid="script-reimport-open"
              onClick={() => setReimporting(!reimporting)}
            >
              Import a new version
            </Button>
            {llmBody ? (
              <Button
                size="sm"
                variant="ghost"
                data-testid="script-write-next"
                title="Write an episode that goes on from this one — how it ended, as many scenes, its mood"
                onClick={() => writeNext(open)}
              >
                Write the next one…
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              data-testid="script-archive"
              title="Take it off the list, kept in the app — its shots stay; Restore under Archived scripts brings it back"
              onClick={() => void archive()}
            >
              Archive
            </Button>
            <Button
              size="sm"
              variant="ghost"
              data-testid="script-save-file"
              title="Download the whole script — text, shots, Who's who, places, bible — as a file; Import a script brings it back"
              onClick={saveAsFile}
            >
              Save as a file
            </Button>
            <DangerAction
              // Asks via confirmLoss(scriptDeleteQuestion) in useSceneScriptsState.remove.
              confirm={null}
              testId="script-delete"
              onClick={() => void remove()}
            >
              Delete
            </DangerAction>
          </div>
          {/* Its run (Script brief item 6): the panel here, under its name — or where it is. */}
          {runPanel?.(open.id, setOpenId)}
          {/* Its story bible (Script brief item 1): what the writer reads for its scenes. */}
          <ScriptBiblePanel
            scriptId={open.id}
            bible={open.bible}
            onSave={next => {
              const patch = setScriptBiblePatch(cache, open.id, next);
              if (patch) update(patch);
            }}
          />
          {/* What it will cost (Script brief item 5): masters, times, Fit to a time budget. */}
          {openParsed ? (
            <ScriptCostPanel
              key={`cost-${open.id}`}
              scenes={openParsed.scenes}
              shots={open.shots}
              masters={masters}
              done={shotDone}
              stillSec={stillSec}
              clipSec={clipSec}
              onLeaveOut={shotIds => {
                const gone = new Set(shotIds);
                const kept = (open.shots ?? []).filter(shot => !gone.has(shot.id));
                const { shots: _all, ...rest } = open;
                const next = {
                  ...rest,
                  ...(kept.length ? { shots: kept } : {}),
                  updatedAt: scriptChangedAt(open),
                };
                update({
                  scripts: (cache.scripts ?? []).map(script =>
                    script.id === open.id ? next : script
                  ),
                });
                setReimportUndo({
                  before: open,
                  applied: next,
                  label: `${shotIds.length} nice-to-have shot${shotIds.length === 1 ? '' : 's'} left out.`,
                });
              }}
            />
          ) : null}
          {/* The table read (Script brief item 4): the script as sound, here — kept voices, stand-ins. */}
          {openParsed?.scenes.length ? (
            <TableReadPanel
              key={`read-${open.id}`}
              parsed={openParsed}
              voices={tableReadVoices({
                speakers: openParsed.scenes.flatMap(scene => scene.speakers),
                castMap: open.castMap,
                cast: cast.map(member => ({
                  ...member,
                  voice: (() => {
                    const voice = castVoiceOf(member.id);
                    return voice
                      ? { sample: voice.sample, ...(castVoiceIsBase(voice) ? { base: true } : {}) }
                      : null;
                  })(),
                })),
                ...(leadSex ? { leadSex } : {}),
              })}
            />
          ) : null}
          {/* The read of the whole script (Script brief item 2): running time, an editor's notes. */}
          {openParsed ? (
            <ScriptReadPanel
              key={open.id}
              title={open.name}
              scenes={openParsed.scenes}
              shots={open.shots}
              notes={open.readNotes}
              {...(open.bible ? { bible: scriptBibleForPrompt(open.bible) } : {})}
              {...(llmBody ? { llmBody } : {})}
              autoRead={readAfterKeep === open.id}
              onAutoReadDone={() => setReadAfterKeep(null)}
              onNotes={next => {
                const patch = setScriptReadNotesPatch(cache, open.id, next);
                if (patch) update(patch);
              }}
            />
          ) : null}
          <NamesAndPlaces
            script={open}
            parsed={openParsed}
            cast={cast}
            locations={locations}
            onCast={(speaker, member) => {
              const patch = setScriptCastPatch(cache, open.id, speaker, member);
              if (patch) update(patch);
            }}
            onPlace={(place, choice) => {
              const patch = setScriptPlacePatch(cache, open.id, place, choice);
              if (patch) update(patch);
            }}
            casting={casting}
            {...(llmBody ? { onMakeCast: speakers => void makeCast(speakers) } : {})}
          />
          {/* What each person wears, story day by story day (Outfit brief item 2): read only. */}
          <ScriptWardrobePanel
            key={`wardrobe-${open.id}`}
            script={open}
            parsed={openParsed}
            shots={scenes}
            onOpenScene={openScene}
          />
          {prepareNote ? (
            <p className="type-caption" data-testid="script-prepare-note">
              {prepareNote}
            </p>
          ) : null}
          {fixError ? (
            <p
              className="type-caption text-[var(--tint-warning-text,var(--accent-text))]"
              role="status"
              data-testid="script-fix-error"
            >
              {fixError}
            </p>
          ) : null}
          {reimporting ? (
            <SceneScriptReimport
              key={reimportText?.text ?? 'by-hand'}
              initialText={reimportText?.text}
              initialScene={reimportText?.scene}
              inUse={inUse}
              script={open}
              parsed={openParsed}
              madeSceneIds={madeSceneIds}
              onClose={() => {
                setReimporting(false);
                setReimportText(undefined);
              }}
              onApply={(next, map) => {
                const saved = saveScriptVersion({ before: open, applied: next, map }, showStored);
                if (typeof saved === 'string') return saved;
                setReimportUndo(saved);
                setReimporting(false);
                setReimportText(undefined);
                return null;
              }}
            />
          ) : null}
          {reimportUndo &&
          reimportUndo.applied.id === open.id &&
          reimportUndo.applied.updatedAt === open.updatedAt ? (
            <p
              className="type-caption flex flex-wrap items-center gap-2"
              data-testid="script-reimport-done"
            >
              {reimportUndo.label ?? 'The new version is in.'}
              <Button
                size="sm"
                variant="ghost"
                data-testid="script-reimport-undo"
                onClick={() => {
                  const failed = undoScriptVersion(reimportUndo, showStored);
                  setReimportUndo(failed ? { ...reimportUndo, error: failed } : null);
                }}
              >
                Undo — back to the version before
              </Button>
              {reimportUndo.error ? <span role="alert">{reimportUndo.error}</span> : null}
            </p>
          ) : null}
          {orphans.length ? (
            <div className="space-y-1" data-testid="script-orphans">
              <p className="type-caption font-medium">Shots from scenes no longer in the script</p>
              <SceneScriptShots
                scene={{
                  id: '~orphans',
                  heading: '',
                  place: '',
                  elements: [],
                  speakers: [],
                  from: 0,
                  to: 0,
                }}
                sceneIndex={-1}
                orphans
                shots={orphans}
                shotsNow={() => orphansNow(open.id)}
                scenes={scenes}
                onShots={kept => {
                  const were = new Set(orphansNow(open.id).map(shot => shot.id));
                  const others = (nowOf(open.id).shots ?? []).filter(shot => !were.has(shot.id));
                  const patch = setScriptShotsPatch(storedScripts(), open.id, [...others, ...kept]);
                  if (patch) update(patch);
                }}
                onMake={() => {}}
                onOpenScene={openScene}
              />
            </div>
          ) : null}
          {coverage ? (
            <p className="type-caption" data-testid="script-coverage">
              <span className="font-medium">Coverage:</span> {coverage.total}
            </p>
          ) : null}
          {board ? (
            <ScriptStoryboard
              rows={storyboard({ scenes: openParsed.scenes, shots: open.shots, made: scenes })}
              onOpenScene={openScene}
              onMake={(card, sceneIndex) => {
                const scene = openParsed.scenes[sceneIndex];
                if (!scene) return;
                const shotIndex = shotsForScene(open.shots, scene.id).findIndex(
                  entry => entry.id === card.shot.id
                );
                makeFromShot(scene, sceneIndex, card.shot, shotIndex);
              }}
            />
          ) : (
            <Reading
              parsed={openParsed}
              metaFor={scene => {
                const counts = coverage?.byScene.get(scene.id)?.counts;
                return counts?.planned
                  ? `${counts.made}/${counts.planned} made · ${counts.kept} kept`
                  : '';
              }}
              shotsFor={(scene, sceneIndex) => {
                const sceneShots = shotsForScene(open.shots, scene.id);
                const sceneCov = coverage?.byScene.get(scene.id);
                const neighbour = (at: number) => {
                  const other = openParsed.scenes[at];
                  return other ? sceneSource(open.source, other) : undefined;
                };
                return (
                  <>
                    {/* Edit in place (Script brief item 3): the edit goes in as a new version does. */}
                    <ScriptSceneEditor
                      // Another script's scene can have the same id: its editor is a new one.
                      key={open.id}
                      sceneId={scene.id}
                      text={sceneSource(open.source, scene)}
                      opened={openedScene(open.source, openParsed, scene)}
                      onUnsaved={(text, { heading }) => {
                        const id = nextUnsaved.current++;
                        setUnsaved(texts => [...texts, { id, script: open.name, heading, text }]);
                      }}
                      onSave={(text, opened) => {
                        // Onto the script as stored now: this page may not have drawn it yet.
                        const now = storedScript(open.id);
                        if (!now)
                          return {
                            reason:
                              'Not saved: this script is no longer here. What you typed is still in the box: copy it first.',
                          };
                        const nowParsed = parseScript(now.source);
                        const target = sceneToSave(now.source, nowParsed, scene.id, opened);
                        if ('reason' in target) return target;
                        const saved = saveSceneText({
                          script: now,
                          parsed: nowParsed,
                          at: nowParsed.scenes.indexOf(target),
                          text,
                          show: showStored,
                        });
                        if (typeof saved === 'string') return { reason: saved };
                        setReimportUndo({
                          ...saved,
                          label: `Scene ${sceneIndex + 1} is changed.`,
                        });
                        return null;
                      }}
                      {...(llmBody
                        ? {
                            onRewrite: async (instruction: string) => {
                              const before = neighbour(sceneIndex - 1);
                              const after = neighbour(sceneIndex + 1);
                              const response = await fetch('/api/script-episode', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                credentials: 'same-origin',
                                body: JSON.stringify({
                                  ...llmBody,
                                  step: 'rewrite',
                                  lead: castName ?? 'the lead',
                                  cast: cast.map(member => ({ name: member.name })),
                                  ...(open.mood && scriptMoodIsAdult(open.mood) && adultAllowed
                                    ? { adult: true }
                                    : {}),
                                  scene: sceneSource(open.source, scene),
                                  instruction,
                                  ...(before ? { before } : {}),
                                  ...(after ? { after } : {}),
                                  // The bible as it stood before this scene: no later scene's reveals.
                                  ...(open.bible
                                    ? {
                                        bible: scriptBibleForPrompt(
                                          scriptBibleBeforeScene(
                                            open.bible,
                                            sceneIndex,
                                            openParsed.scenes.length
                                          )
                                        ),
                                      }
                                    : {}),
                                }),
                              });
                              const data = (await response.json().catch(() => ({}))) as {
                                text?: string;
                                error?: string;
                              };
                              if (!response.ok || !data.text)
                                throw new Error(data.error ?? 'The writer did not rewrite it.');
                              return data.text;
                            },
                          }
                        : {})}
                    />
                    <SceneScriptShots
                      masterMark={shotId => {
                        const marks = masters.get(scene.id);
                        return marks?.master === shotId
                          ? 'master'
                          : marks?.cuts.has(shotId)
                            ? 'cut'
                            : undefined;
                      }}
                      coverage={sceneCov ? coverageSummary(sceneCov.counts) : ''}
                      findings={sceneCov?.findings}
                      onDecide={(id, kind) =>
                        kind ? decideFinding(id, kind) : undecideFinding(id)
                      }
                      {...(llmBody
                        ? {
                            onFixNote: (finding: ContinuityFinding) => void fixNote(finding, scene),
                          }
                        : {})}
                      fixingNote={fixingNote}
                      scene={scene}
                      sceneIndex={sceneIndex}
                      shots={sceneShots}
                      shotsNow={() => shotsForScene(nowOf(open.id).shots, scene.id)}
                      scriptShots={open.shots ?? []}
                      scenes={scenes}
                      onShots={next => {
                        const patch = setScriptShotsPatch(
                          storedScripts(),
                          open.id,
                          withSceneShots(
                            nowOf(open.id).shots,
                            scene.id,
                            next,
                            shotIdsInUse(
                              { id: open.id, shots: nowOf(open.id).shots },
                              scenes,
                              scene.id
                            )
                          )
                        );
                        if (patch) update(patch);
                      }}
                      onMake={(shot, shotIndex) => makeFromShot(scene, sceneIndex, shot, shotIndex)}
                      onOpenScene={openScene}
                      {...(llmBody
                        ? {
                            onDraftWithLlm: async () => {
                              const drafted = await requestShotDraft(scene, llmBody, {
                                adult: adultAllowed && scriptMoodIsAdult(open.mood),
                              });
                              const { shots, parsed } = nowOf(open.id);
                              const still = parsed.scenes.find(entry => entry.id === scene.id);
                              // Asked only for a scene with no shots: any there now are yours.
                              const mine = shotsForScene(shots, scene.id).length > 0;
                              if (still && !mine && sceneTextOf(still) === sceneTextOf(scene))
                                return drafted;
                              const why = `The LLM’s draft for “${scene.heading}” wasn’t used: the scene’s text or its shots changed meanwhile, and stay as you left them.`;
                              // Its heading changed: this list is gone, so it's said above.
                              if (!still) setPrepareNote(why);
                              throw new Error(why);
                            },
                          }
                        : {})}
                      {...(prepareRun && sceneShots.length
                        ? { onPrepareRun: () => prepare(scene.id) }
                        : {})}
                    />
                  </>
                );
              }}
            />
          )}
        </div>
      ) : null}
    </>
  );
}
