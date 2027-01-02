'use client';

import { useId, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { momentInScriptNow } from '@/lib/day/day-as-short';
import { SCENE_SCRIPTS_CHANGED_EVENT } from '@/lib/day/scene-script-store';
import { loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import type { SavedScene, SceneVersionChoice as Choice } from '@/lib/day/scenes';
import { pendingFromLabel, sceneVersionRows } from '@/lib/day/scene-versions';

function onScripts(read: () => void): () => void {
  window.addEventListener(SCENE_SCRIPTS_CHANGED_EVENT, read);
  return () => window.removeEventListener(SCENE_SCRIPTS_CHANGED_EVENT, read);
}

/** What the script says now where the saved shot doesn't, by the row it is shown in. */
function useInScriptNow(scene: SavedScene): Record<string, string | undefined> {
  const { scripts } = useSyncExternalStore(onScripts, loadSceneScriptStore, loadSceneScriptStore);
  // Only a Short card's version is written into the script when kept.
  const script =
    scene.pendingEdit?.from === 'short'
      ? scripts.find(entry => entry.id === scene.fromScript?.scriptId)
      : undefined;
  const { heading, beat, line } = script ? momentInScriptNow(script, scene) : {};
  return { place: heading, beat, line };
}

function ago(at: number, now = Date.now()): string {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString();
}

/** One shot's two versions, side by side, with the three choices. */
function VersionPair({
  scene,
  open,
  onChoose,
  onOpen,
}: {
  scene: SavedScene;
  open: boolean;
  onChoose: (sceneId: string, choice: Choice) => void;
  onOpen?: (sceneId: string) => void;
}) {
  const titleId = useId();
  const inScript = useInScriptNow(scene);
  const edit = scene.pendingEdit;
  if (!edit) return null;
  const rows = sceneVersionRows(scene, edit);
  const differing = rows.filter(row => row.differs).map(row => row.label.toLowerCase());
  return (
    <section
      aria-labelledby={titleId}
      className="rounded-[var(--radius-lg)] border border-[var(--tint-warning-border)] bg-[var(--bg-elevated)] p-3 shadow-sm"
      data-testid={`scene-version-choice-${scene.id}`}
    >
      <h2 id={titleId} className="type-heading">
        Two versions of {scene.name}
      </h2>
      <p className="type-caption mt-1 text-[var(--text-muted)]">
        It was changed on {pendingFromLabel(edit.from)} ({ago(edit.at)}) while the saved shot
        changed too. Nothing was written over either — choose which to keep.
        {differing.length ? ` They differ in: ${differing.join(', ')}.` : ''}
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full border-separate border-spacing-y-1 text-sm">
          <thead>
            <tr className="type-caption text-left text-[var(--text-muted)]">
              <th scope="col" className="w-24 pr-2 font-medium">
                <span className="sr-only">Field</span>
              </th>
              <th scope="col" className="pr-2 font-medium">
                This page’s
              </th>
              <th scope="col" className="font-medium">
                Saved
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr
                key={row.key}
                data-testid={`scene-version-row-${row.key}`}
                data-differs={row.differs ? 'true' : 'false'}
                className={
                  row.differs || inScript[row.key] !== undefined
                    ? 'bg-[var(--tint-warning-bg)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                }
              >
                <th
                  scope="row"
                  className="rounded-l-[var(--radius-sm)] px-2 py-1 text-left align-top type-caption font-medium"
                >
                  {row.label}
                  {row.differs ? <span className="sr-only"> (differs)</span> : null}
                </th>
                <td className="px-2 py-1 align-top break-words">
                  {row.page || <span className="text-[var(--text-muted)]">—</span>}
                </td>
                <td className="rounded-r-[var(--radius-sm)] px-2 py-1 align-top break-words">
                  {row.saved || <span className="text-[var(--text-muted)]">—</span>}
                  {inScript[row.key] !== undefined ? (
                    <p className="mt-1" data-testid={`scene-version-script-${row.key}`}>
                      <span className="font-medium">In the script now:</span>{' '}
                      {inScript[row.key] || 'nothing'}
                    </p>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          data-testid="scene-version-keep-page"
          title="Make this page’s version the shot (the saved one is replaced)"
          onClick={() => onChoose(scene.id, 'page')}
        >
          Keep this page’s
        </Button>
        <Button
          size="sm"
          variant="secondary"
          data-testid="scene-version-keep-saved"
          title="Keep the saved shot (this page’s version is dropped)"
          onClick={() => onChoose(scene.id, 'saved')}
        >
          Keep the saved one
        </Button>
        <Button
          size="sm"
          variant="ghost"
          data-testid="scene-version-keep-both"
          title="Keep the saved shot, and this page’s version as a new shot beside it"
          onClick={() => onChoose(scene.id, 'both')}
        >
          Keep both
        </Button>
        {!open && onOpen ? (
          <Button
            size="sm"
            variant="ghost"
            data-testid="scene-version-open"
            onClick={() => onOpen(scene.id)}
          >
            Open the shot
          </Button>
        ) : null}
      </div>
    </section>
  );
}

/**
 * The chooser for shots with two versions (Scene revision design, step 3): a clashing edit kept
 * on its Scene (SavedScene.pendingEdit) beside the saved shot, the fields that differ marked.
 * Not a dialog: it sits on the page, and nothing else on the page waits for it.
 */
export default function SceneVersionChoice({
  scenes,
  activeId,
  onChoose,
  onOpen,
  className = '',
}: {
  /** The Cast's shots with a pending edit. */
  scenes: readonly SavedScene[];
  activeId?: string;
  onChoose: (sceneId: string, choice: Choice) => void;
  /** Open a shot that isn't the open one. */
  onOpen?: (sceneId: string) => void;
  className?: string;
}) {
  if (!scenes.length) return null;
  // The open shot first.
  const ordered = [...scenes].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId));
  return (
    <div className={`space-y-2 ${className}`.trim()} data-testid="scene-version-choice">
      {ordered.map(scene => (
        <VersionPair
          key={scene.id}
          scene={scene}
          open={scene.id === activeId}
          onChoose={onChoose}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}
