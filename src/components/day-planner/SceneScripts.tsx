'use client';

import EpisodeWriterSheet from '@/components/day-planner/EpisodeWriterSheet';
import { Button } from '@/components/ui/Button';
import { FieldError } from '@/components/ui/Field';
import { ToolSection } from '@/components/ui/ToolPageShell';
import UploadButton from '@/components/ui/UploadButton';
import { readScriptArchive } from '@/lib/day/scene-scripts';
import { useSceneScripts } from '@/hooks/day-planner/useSceneScripts';
import { getCharacter } from '@/lib/character/os';
import { episodeCastAbout, episodeCastRelation } from '@/lib/day/episode-cast';
import { castCharacterDraft } from '@/lib/cast/character-profile';

import { Reading } from '@/components/day-planner/SceneScriptParts';
import {
  useSceneScriptsState,
  type SceneScriptsProps,
} from '@/components/day-planner/useSceneScriptsState';
import { SceneScriptReading } from '@/components/day-planner/SceneScriptReading';
import { AutopilotPanel } from '@/components/day-planner/AutopilotPanel';

/**
 * The Scene page's Script section (M3 S2): import a screenplay (Fountain or plain text) for the
 * Cast, see how it reads — scene by scene, what wasn't understood — and keep it. Its scenes become
 * planned shots and Scenes in S4.
 */
export default function SceneScripts(props: SceneScriptsProps) {
  const s = useSceneScriptsState(props);
  const {
    castId,
    castName,
    cast,
    prepareRun,
    llmBody,
    onStartRun,
    scripts,
    scriptMeta,
    locations,
    openId,
    setOpenId,
    draft,
    setDraft,
    writtenRef,
    setDraftMood,
    setDraftSeries,
    writingEpisode,
    setWritingEpisode,
    revealScripts,
    writeSeed,
    writerJobId,
    writeSeedKey,
    error,
    setError,
    shelfNote,
    runPanel,
    archived,
    restoreArchived,
    scenes,
    draftParsed,
    keep,
    restore,
    runAutopilot,
    autopilotNote,
    autopilotJob,
    autopilotDriven,
    givenVoices,
    answerGivenVoices,
    goAutopilot,
    carryOnAutopilot,
    stopAutopilot,
    autopilotHandOn,
    followAutopilot,
    cache,
  } = s;
  const autopilotScript = autopilotJob?.scriptId
    ? (cache.scripts?.find(entry => entry.id === autopilotJob.scriptId) ?? null)
    : null;
  return (
    <ToolSection id="scene-scripts" data-testid="scene-scripts" title="Script">
      <p className="type-caption mb-2 text-[var(--text-muted)]">
        A screenplay for {castName ?? 'this Cast'} — Fountain or plain text. See how it reads, scene
        by scene, then plan each scene&apos;s shots and make them shots.
      </p>
      <AutopilotPanel
        note={autopilotNote}
        job={autopilotJob}
        driven={autopilotDriven}
        script={autopilotScript}
        onGo={goAutopilot}
        givenVoices={givenVoices}
        onVoicesAnswer={answerGivenVoices}
        onCarryOn={() => void carryOnAutopilot()}
        onStop={() => void stopAutopilot()}
        onOpenScript={id => {
          setDraft(null);
          setOpenId(id);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        {scripts.map(script => (
          <Button
            key={script.id}
            size="sm"
            variant={script.id === openId ? 'secondary' : 'ghost'}
            aria-pressed={script.id === openId}
            data-testid={`script-open-${script.id}`}
            onClick={() => {
              setDraft(null);
              setOpenId(script.id === openId ? null : script.id);
            }}
          >
            <span className="flex flex-col items-start leading-tight">
              <span>{script.name}</span>
              <span
                className="type-caption font-normal text-[var(--text-muted)]"
                data-testid={`script-meta-${script.id}`}
              >
                {scriptMeta.get(script.id)}
              </span>
            </span>
          </Button>
        ))}
        <Button
          size="sm"
          variant={scripts.length ? 'ghost' : 'secondary'}
          data-testid="script-import"
          onClick={() => {
            setOpenId(null);
            setDraft(draft === null ? '' : null);
            setDraftSeries(null);
            setError(null);
          }}
        >
          {draft === null ? 'Import a script' : 'Cancel'}
        </Button>
        {llmBody && draft === null ? (
          <Button
            size="sm"
            variant="ghost"
            data-testid="script-write-episode"
            title="From a premise: an outline, then the screenplay scene by scene, by your LLM"
            onClick={() => setWritingEpisode(true)}
          >
            Write an episode…
          </Button>
        ) : null}
      </div>
      {llmBody ? (
        <EpisodeWriterSheet
          key={writeSeedKey}
          seed={writeSeed}
          open={writingEpisode}
          castId={castId}
          writerJobId={writerJobId}
          lead={castName ?? 'the lead'}
          // Who each is (looks, what they are to the lead, how they talk) and the film's places.
          cast={cast.map(member => {
            const record = getCharacter(member.id);
            const about = episodeCastAbout(record, getCharacter(castId));
            // The story bible's start (Cast item 1): what they are to the lead, their Character.
            const relation = episodeCastRelation(record, getCharacter(castId));
            const character = record ? castCharacterDraft(record) : {};
            return {
              name: member.name,
              ...(member.sex ? { sex: member.sex } : {}),
              ...(about ? { about } : {}),
              ...(relation ? { relation } : {}),
              ...(Object.keys(character).length ? { character } : {}),
            };
          })}
          places={locations.map(location => location.name)}
          llmBody={llmBody}
          onClose={() => setWritingEpisode(false)}
          onDone={(fountain, pilot, kept, fallbacks) => {
            setWritingEpisode(false);
            setOpenId(null);
            setError(null);
            setDraftSeries(kept ?? null);
            if (pilot) void runAutopilot(fountain, pilot, kept, fallbacks);
            else {
              setDraft(fountain);
              writtenRef.current = {
                text: fountain,
                ...(writeSeed?.tone ? { tone: writeSeed.tone } : {}),
              };
              setDraftMood(writeSeed?.mood ?? null);
              // On a Cast with no script yet, the box is under the page's folded More.
              revealScripts();
            }
          }}
          canAutopilot={Boolean(prepareRun && onStartRun)}
          autopilotHandOn={autopilotHandOn}
          onHandedOn={followAutopilot}
        />
      ) : null}

      {/* No script open: the run that is going, and a way to its script (Script brief item 6). */}
      {openId ? null : runPanel?.(null, setOpenId)}
      {/* Archived scripts (Script brief item 7): kept in the app, off the list; Restore. */}
      {archived?.length ? (
        <details className="mt-2" data-testid="script-archived">
          <summary className="type-caption cursor-pointer">
            Archived scripts ({archived.length})
          </summary>
          <ul className="mt-1 space-y-1">
            {archived.map(entry => {
              const linked = scenes.filter(scene => scene.fromScript?.scriptId === entry.id).length;
              return (
                <li
                  key={entry.id}
                  className="type-caption flex flex-wrap items-center gap-2"
                  data-testid={`script-archived-${entry.id}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{entry.name}</span> · archived{' '}
                    {new Date(entry.archivedAt).toLocaleDateString()} · {entry.scenes} scene
                    {entry.scenes === 1 ? '' : 's'}
                    {entry.shots ? ` · ${entry.shots} planned shots` : ''}
                    {linked ? ` · ${linked} made` : ''}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid={`script-restore-${entry.id}`}
                    onClick={() => void restoreArchived(entry.id)}
                  >
                    Restore
                  </Button>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
      {shelfNote ? (
        <p className="type-caption mt-2" role="status" data-testid="script-shelf-note">
          {shelfNote}
        </p>
      ) : null}
      {draft !== null ? (
        <div className="mt-3 space-y-2" data-testid="script-import-form">
          <textarea
            aria-label="Script text"
            className="h-48 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2 font-mono text-xs"
            placeholder={'INT. KITCHEN - MORNING\n\nShe pours coffee.\n\nNORA\nCoffee first.'}
            value={draft}
            data-testid="script-import-text"
            onChange={event => {
              setDraft(event.target.value);
              // Edited by hand, it is no longer quite what was written — its summary goes.
              setDraftSeries(null);
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <UploadButton
              label="Upload a file…"
              accept=".fountain,.spmd,.txt,.md,.json,text/plain,application/json"
              testId="script-import-file"
              onFile={file =>
                void file.text().then(text => {
                  // An archived script (Archive's file) comes back whole; anything else reads.
                  const archived = readScriptArchive(text, castId);
                  if (archived) void restore(archived);
                  else {
                    writtenRef.current = null;
                    setDraft(text);
                    setDraftSeries(null);
                  }
                })
              }
            />
            <Button
              size="sm"
              variant="primary"
              disabled={!draftParsed}
              data-testid="script-keep"
              onClick={keep}
            >
              Keep this script
            </Button>
          </div>
          {error ? <FieldError>{error}</FieldError> : null}
          {draftParsed ? <Reading parsed={draftParsed} /> : null}
        </div>
      ) : null}

      <SceneScriptReading s={s} />
    </ToolSection>
  );
}

/**
 * The Script section on the script store (M6 V6/V7, useSceneScripts): a script saved re-renders
 * this section only, not the whole Scene page around it.
 */
export function SceneScriptsSection({
  sceneTool,
  ...props
}: Omit<Parameters<typeof SceneScripts>[0], 'cache' | 'update'> & {
  sceneTool: Parameters<typeof useSceneScripts>[0];
}) {
  const { cache, update } = useSceneScripts(sceneTool);
  return <SceneScripts {...props} cache={cache} update={update} />;
}
