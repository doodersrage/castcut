'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CASTCUT_NODE_TYPES } from '@/lib/castcut/nodes';
import { describeCastcutNodesStatus, type CastcutNodesStatus } from '@/lib/castcut/nodes-setup';
import { settingsComfyUiSectionHref } from '@/lib/settings/comfyui-nav';

/** The pack's status as Settings reads it, asked once in a while for every hint on the page. */
const STATUS_TTL_MS = 5 * 60 * 1000;
let statusRead: { at: number; read: Promise<CastcutNodesStatus | null> } | null = null;

function readPackStatus(): Promise<CastcutNodesStatus | null> {
  if (statusRead && Date.now() - statusRead.at < STATUS_TTL_MS) return statusRead.read;
  const read = fetch('/api/comfyui/castcut-nodes', { cache: 'no-store' })
    .then(async response =>
      response.ok ? ((await response.json()) as { status?: CastcutNodesStatus | null }) : null
    )
    .then(report => report?.status ?? null)
    .catch(() => null);
  statusRead = { at: Date.now(), read };
  return read;
}

type HintState = { kind: 'missing' } | { kind: 'outdated'; status: CastcutNodesStatus } | null;

/**
 * One line pointing at Settings → ComfyUI → Castcut nodes when ComfyUI lacks the pack (from the
 * cached object_info — no extra request when it is already loaded), or when the pack there is
 * older than the one this app ships (in Settings' words). Renders nothing when the pack is there
 * and up to date, or ComfyUI could not be read.
 */
export default function CastcutNodesHint({
  children,
  className = '',
  testId = 'castcut-nodes-hint',
}: {
  /** What the pack would change here, e.g. "Best of two runs as two jobs". */
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  const [hint, setHint] = useState<HintState>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { fetchComfyObjectInfoNodeTypesCached } =
          await import('@/lib/comfyui/object-info-cache');
        const nodeTypes = await fetchComfyObjectInfoNodeTypesCached();
        if (cancelled || !nodeTypes || nodeTypes.size === 0) return;
        if (!CASTCUT_NODE_TYPES.every(type => nodeTypes.has(type))) {
          setHint({ kind: 'missing' });
          return;
        }
        // The pack is there: its version, as Settings reads it.
        const status = await readPackStatus();
        if (!cancelled && status?.state === 'outdated') setHint({ kind: 'outdated', status });
      } catch {
        // no hint without object_info
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!hint) return null;
  const outdated = hint.kind === 'outdated';
  return (
    <p
      className={`type-caption text-[var(--text-muted)] ${className}`.trim()}
      data-testid={testId}
      data-state={hint.kind}
    >
      {outdated ? `Castcut nodes: ${describeCastcutNodesStatus(hint.status)}` : children}{' '}
      <Link href={settingsComfyUiSectionHref('castcut-nodes')} className="ui-text-link">
        {outdated ? 'Update Castcut nodes →' : 'Install Castcut nodes →'}
      </Link>
    </p>
  );
}
