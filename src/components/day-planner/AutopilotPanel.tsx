'use client';

import { CardAction, DangerAction, MainButton, StepButton } from '@/components/ui/clickables';
import type { AutopilotJob } from '@/lib/day/autopilot-job-client';
import { clockOf, scriptRunningTime } from '@/lib/day/script-read';
import { fallbackLines } from '@/lib/llm/fallback-tally';
import type { SavedScript } from '@/lib/day/scene-scripts';
import { parseScript } from '@/lib/script/parse';
import { letGoWaitingEpisodeQuestion } from '@/lib/day/short-loss-questions';
import { GivenVoicesList } from './GivenVoicesList';

const names = (list: readonly string[]) => list.join(', ').replace(/, ([^,]*)$/, ' and $1');

/**
 * The episode autopilot on Script (stage 1): where it is while this page drives it, and — for
 * one found here after its page closed — the review point: the script written and its shots
 * planned, nothing rendered yet; one click makes the Cast and starts the run. Or why it waits.
 */
export function AutopilotPanel({
  note,
  job,
  driven,
  script,
  onGo,
  onCarryOn,
  onStop,
  onOpenScript,
  givenVoices,
  onVoicesAnswer,
}: {
  note: string | null;
  job: AutopilotJob | null;
  /** This page started it and goes on by itself: only its note shows. */
  driven: boolean;
  /** Its script, if this page has it. */
  script: SavedScript | null;
  onGo: () => void;
  onCarryOn: () => void;
  onStop: () => void;
  onOpenScript: (id: string) => void;
  /**
   * Cast ids just given a voice. `waiting`: the run waits for Start the run (true) or Don't
   * render it (false); else the run has started and the list stays until Done.
   */
  givenVoices?: { ids: readonly string[]; waiting: boolean } | null;
  onVoicesAnswer?: (start: boolean) => void;
}) {
  const voices = givenVoices?.ids.length ? givenVoices : null;
  // While the voices wait, the run is already being started: no second Start.
  const review = job && !driven && !voices?.waiting ? job : null;
  if (!note && !review && !voices) return null;
  const parsed = review && script ? parseScript(script.source) : null;
  const time = parsed && script ? scriptRunningTime(parsed.scenes, script.shots) : null;
  const notes = script?.readNotes?.filter(entry => !entry.dismissed).length ?? 0;
  return (
    <div
      className="my-2 space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-2"
      data-testid="script-autopilot-panel"
    >
      {note ? (
        <p className="type-caption font-medium" role="status" data-testid="script-autopilot">
          {note}
        </p>
      ) : null}
      {voices ? (
        <GivenVoicesList
          memberIds={voices.ids}
          waiting={voices.waiting}
          onStart={() => onVoicesAnswer?.(true)}
          onStop={() => {
            onVoicesAnswer?.(false);
            if (voices.waiting) onStop();
          }}
        />
      ) : null}
      {review?.status === 'running' ? (
        <p className="type-caption" data-testid="script-autopilot-review">
          The autopilot is on “{review.title}”: {review.stage} You can close this page; you’ll get a
          notice when it’s ready to render.
        </p>
      ) : null}
      {review?.status === 'ready' ? (
        <div className="space-y-1.5" data-testid="script-autopilot-review">
          <p className="type-caption font-medium">
            “{review.title}” is ready to render — rendering hasn’t begun.
          </p>
          {fallbackLines(review.fallbacks).map(line => (
            <p
              key={line}
              className="type-caption ui-status-warning"
              data-testid="script-autopilot-fallback"
            >
              {line}
            </p>
          ))}
          <p className="type-caption">
            {review.shots} shots planned
            {time ? ` · about ${clockOf(time.seconds)} running time` : ''}
            {notes ? ` · ${notes} note${notes === 1 ? '' : 's'} from the read-through` : ''}. Read
            it first if you like (Read it through, below): change a scene and its shots are planned
            again when you start.
          </p>
          <div className="flex flex-wrap gap-2">
            <MainButton size="sm" testId="script-autopilot-go" onClick={onGo}>
              {review.toCast.length
                ? `Make ${names(review.toCast)} ${review.toCast.length === 1 ? 'a Cast member' : 'Cast members'} and start the run`
                : 'Start the run'}
            </MainButton>
            {review.scriptId && !script ? (
              <StepButton
                size="sm"

                testId="script-autopilot-open"
                onClick={() => onOpenScript(review.scriptId!)}
              >
                Open the script
              </StepButton>
            ) : null}
            <CardAction label="Don’t render it" testId="script-autopilot-stop" onClick={onStop} />
          </div>
        </div>
      ) : null}
      {review?.status === 'waiting' ? (
        <div className="space-y-1.5" data-testid="script-autopilot-review">
          <p className="type-caption">
            The autopilot is waiting: keeping “{review.title}” would go over this Cast’s script
            limit, and nothing was archived. Choose one to archive, then it carries on. Rendering
            hasn’t begun.
          </p>
          <div className="flex flex-wrap gap-2">
            <MainButton
              size="sm"

              testId="script-autopilot-carry-on"
              onClick={onCarryOn}
            >
              Choose one to archive…
            </MainButton>
            <DangerAction
              confirm={letGoWaitingEpisodeQuestion(review.title)}
              onClick={onStop}

              testId="script-autopilot-stop"
            >
              Don’t make it
            </DangerAction>
          </div>
        </div>
      ) : null}
      {review && (review.status === 'error' || review.status === 'stopped') ? (
        <div className="space-y-1.5" data-testid="script-autopilot-review">
          <p className="type-caption">
            The autopilot stopped before the run{review.error ? `: ${review.error}` : '.'} Rendering
            hasn’t begun.
          </p>
          <div className="flex flex-wrap gap-2">
            <MainButton
              size="sm"

              testId="script-autopilot-carry-on"
              onClick={onCarryOn}
            >
              Carry on
            </MainButton>
            <CardAction label="Leave it" testId="script-autopilot-stop" onClick={onStop} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
