'use client';

import { Button } from '@/components/ui/Button';
import { CardAction } from '@/components/ui/clickables';
import {
  cutRenderDownloadUrl,
  cutRenderKeptUntil,
  cutRenderLeftOutNote,
  cutRenderSoundNote,
  type CutRender,
} from '@/lib/film/cut-render-queue';
import { EXPORT_PROFILES, type ExportProfileId } from '@/lib/film/export-profiles';
import {
  cutRenderBytes,
  cutRenderClearQuestion,
  cutRenderRemoveQuestion,
} from '@/lib/film/cut-render-loss';
import { confirmLoss } from '@/components/ui/confirm-loss';

const STATUS: Record<CutRender['status'], string> = {
  waiting: 'Waiting',
  running: 'Rendering',
  done: 'Ready',
  error: 'Failed',
};

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

const size = (bytes?: number) => (cutRenderBytes(bytes) ? ` · ${cutRenderBytes(bytes)}` : '');

/**
 * Removing a finished render deletes its files on the server for good, so Remove and Clear
 * finished ask first, naming the files and sizes (the owner's delete rule; cut-render-loss.ts).
 * A waiting or failed render has no file and just leaves the queue. Both are danger-styled and
 * set apart from the Download / Stems links and the add buttons.
 *
 * Cut → Export: the render queue. Line up a version per profile, the ProRes master or an
 * audio-described one: each is the cut as it is when added, rendered on the server one after
 * another (useCutRenders) — the page can be closed. They wait in the data folder's cut-renders/
 * to be downloaded, for a week (not kept on the Cast).
 */
export default function CutRenderQueue({
  queue,
  keepMs,
  disabled,
  onQueue,
  onRemove,
  onClear,
}: {
  queue: readonly CutRender[];
  /** How long a finished render is kept on the server. */
  keepMs?: number;
  disabled?: boolean;
  onQueue: (item: {
    label: string;
    profile?: ExportProfileId;
    master?: boolean;
    extra?: { audioDescription?: boolean };
  }) => void;
  onRemove: (id: string) => void;
  /** Clears the finished renders with these ids (the ones the question counted). */
  onClear: (ids: string[]) => void;
}) {
  const finished = queue.some(entry => entry.status === 'done' || entry.status === 'error');
  const clearQuestion = cutRenderClearQuestion(queue);
  const remove = async (entry: CutRender) => {
    const question = cutRenderRemoveQuestion(entry);
    if (question && !(await confirmLoss(question))) return;
    onRemove(entry.id);
  };
  const clear = async () => {
    // The ones counted now: one that finishes while the question is open isn't deleted unasked.
    const ids = queue
      .filter(entry => entry.status === 'done' || entry.status === 'error')
      .map(entry => entry.id);
    if (clearQuestion && !(await confirmLoss(clearQuestion))) return;
    onClear(ids);
  };
  return (
    <details className="space-y-1.5" data-testid="cut-render-queue" open={queue.length > 0}>
      <summary className="type-caption cursor-pointer font-medium">
        Render queue{queue.length ? ` · ${queue.length}` : ''}
      </summary>
      <p className="type-caption text-[var(--text-muted)]">
        Line up versions of the cut as it is now. They render on the server one after another, so
        this page can be closed; reopen Cut to download them. Finished files are kept in the
        server’s data folder (cut-renders) for {Math.round((keepMs ?? 7 * 864e5) / 864e5)} days, or
        until you remove them.
      </p>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Add to the render queue">
        {EXPORT_PROFILES.map(profile => (
          <Button
            key={profile.id}
            size="sm"
            variant="ghost"
            disabled={disabled}
            title={profile.hint}
            data-testid={`cut-queue-${profile.id}`}
            onClick={() => onQueue({ label: profile.label, profile: profile.id })}
          >
            + {profile.label}
          </Button>
        ))}
        <CardAction
          label="+ ProRes master"
          disabledReason={disabled ? 'Wait until this cut is ready.' : null}
          testId="cut-queue-prores"
          onClick={() => onQueue({ label: 'ProRes master', master: true })}
        />
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          data-testid="cut-queue-audio-description"
          title="Every shot with nothing said gets a short description of what is seen, in a narrator's voice — an accessible version for blind and low-vision viewers"
          onClick={() => onQueue({ label: 'Audio-described', extra: { audioDescription: true } })}
        >
          + Audio-described
        </Button>
      </div>
      {queue.length ? (
        <ol className="space-y-1" data-testid="cut-queue-list">
          {queue.map(entry => (
            <li
              key={entry.id}
              className="type-caption flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-1"
              data-testid="cut-queue-item"
              data-status={entry.status}
            >
              <span className="min-w-0">
                <span className="font-medium">{entry.label}</span>
                <span className="block text-[var(--text-muted)]" data-testid="cut-queue-progress">
                  {entry.status === 'running'
                    ? `${entry.progress || 'Rendering'} · ${Math.round(entry.ratio * 100)}%`
                    : entry.status === 'error'
                      ? entry.error || 'The encode failed.'
                      : entry.status === 'done'
                        ? `${entry.extension === 'mov' ? 'MOV' : 'MP4'}${size(entry.byteLength)} · kept until ${day(cutRenderKeptUntil(entry, keepMs) ?? entry.createdAt)}`
                        : entry.progress || 'Waiting'}
                </span>
                {cutRenderLeftOutNote(entry) ? (
                  <span
                    className="block text-[var(--text-muted)]"
                    data-testid="cut-queue-left-out-note"
                  >
                    This film {cutRenderLeftOutNote(entry)}
                  </span>
                ) : null}
                {cutRenderSoundNote(entry) ? (
                  // What the render has to say (the sound-only raise's counts, clips Smooth motion left as
                  // made), as an in-page render says it in Cut's status.
                  <span
                    className="block text-[var(--text-muted)]"
                    data-testid="cut-queue-sound-note"
                  >
                    Note: {cutRenderSoundNote(entry)}
                  </span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-2 text-[var(--text-muted)]">
                {STATUS[entry.status]}
                {entry.status === 'done' ? (
                  <>
                    <a
                      className="underline"
                      href={cutRenderDownloadUrl(entry.id, 'film')}
                      download
                      data-testid="cut-queue-download"
                    >
                      Download
                    </a>
                    {entry.hasStems ? (
                      <a
                        className="underline"
                        href={cutRenderDownloadUrl(entry.id, 'stems')}
                        download
                      >
                        Stems
                      </a>
                    ) : null}
                  </>
                ) : null}
                {entry.status !== 'running' ? (
                  // Set apart from Download / Stems: a rule between them, and the danger colour.
                  <span className="ml-1 border-l border-[var(--border-subtle)] pl-3">
                    <Button
                      size="sm"
                      variant="danger-text"
                      aria-label={
                        entry.status === 'done'
                          ? `Remove ${entry.label} and delete its file`
                          : `Take ${entry.label} out of the queue`
                      }
                      aria-haspopup={entry.status === 'done' ? 'dialog' : undefined}
                      data-testid="cut-queue-remove"
                      onClick={() => void remove(entry)}
                    >
                      {entry.status === 'done' ? 'Remove…' : 'Remove'}
                    </Button>
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {finished ? (
        <div className="flex justify-end border-t border-[var(--border-subtle)] pt-1.5">
          <Button
            size="sm"
            variant="danger-text"
            aria-haspopup={clearQuestion ? 'dialog' : undefined}
            onClick={() => void clear()}
            data-testid="cut-queue-clear"
          >
            {clearQuestion ? 'Clear finished…' : 'Clear finished'}
          </Button>
        </div>
      ) : null}
    </details>
  );
}
