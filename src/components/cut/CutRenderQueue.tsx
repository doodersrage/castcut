'use client';

import { Button } from '@/components/ui/Button';
import {
  cutRenderDownloadUrl,
  cutRenderKeptUntil,
  type CutRender,
} from '@/lib/film/cut-render-queue';
import { EXPORT_PROFILES, type ExportProfileId } from '@/lib/film/export-profiles';

const STATUS: Record<CutRender['status'], string> = {
  waiting: 'Waiting',
  running: 'Rendering',
  done: 'Ready',
  error: 'Failed',
};

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

const size = (bytes?: number) =>
  bytes === undefined
    ? ''
    : bytes >= 1e9
      ? ` · ${(bytes / 1e9).toFixed(1)} GB`
      : ` · ${Math.max(1, Math.round(bytes / 1e6))} MB`;

/**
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
  onClear: () => void;
}) {
  const finished = queue.some(entry => entry.status === 'done' || entry.status === 'error');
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
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          data-testid="cut-queue-prores"
          onClick={() => onQueue({ label: 'ProRes master', master: true })}
        >
          + ProRes master
        </Button>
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
                  <Button
                    size="sm"
                    variant="underline"
                    aria-label={`Take ${entry.label} out of the queue`}
                    data-testid="cut-queue-remove"
                    onClick={() => onRemove(entry.id)}
                  >
                    Remove
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {finished ? (
        <Button size="sm" variant="underline" onClick={onClear} data-testid="cut-queue-clear">
          Clear finished
        </Button>
      ) : null}
    </details>
  );
}
