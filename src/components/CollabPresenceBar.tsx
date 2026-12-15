'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildCollabShareUrl,
  collabDraftSignature,
  normalizeCollabProjectId,
  readCollabProjectIdFromSearch,
  shouldWarnRemoteDraft,
  type CollabDraftFields,
  type CollabDraftPayload,
  type CollabDraftSource,
  type CollabPresencePeer,
  type CollabStatus,
} from '@/lib/storage/collab-presence';
import { Button } from '@/components/ui/Button';
import { SelectInput } from '@/components/ui/Field';

type CollabPresenceBarProps = {
  tool?: string;
  draft?: string;
  draftFields?: CollabDraftFields;
  /** Pictures the draft's text came from (a Gallery handoff): the server checks them. */
  draftSources?: CollabDraftSource[];
  onApplyRemoteDraft?: (payload: CollabDraftPayload) => void;
};

let statusRequest: Promise<CollabStatus> | null = null;

/** Is collab on, and which rooms are open to this account? Asked once per page load. */
function loadCollabStatus(): Promise<CollabStatus> {
  if (!statusRequest) {
    statusRequest = fetch('/api/collab/status', { cache: 'no-store' })
      .then(response => response.json() as Promise<CollabStatus>)
      .then(status => (status && typeof status === 'object' ? status : { enabled: false as const }))
      .catch(() => ({ enabled: false as const }));
  }
  return statusRequest;
}

/**
 * Presence strip for shared projects — SSE /api/collab. Hidden when the server has collab off.
 * The room, the name shown and the presence id all come from the server.
 */
export default function CollabPresenceBar({
  tool,
  draft,
  draftFields,
  draftSources,
  onApplyRemoteDraft,
}: CollabPresenceBarProps) {
  const [status, setStatus] = useState<CollabStatus | null>(null);
  const [self, setSelf] = useState<{ peerId: string; displayName: string } | null>(null);
  const [peers, setPeers] = useState<CollabPresencePeer[]>([]);
  const [barOpen, setBarOpen] = useState(false);
  const [remoteDraft, setRemoteDraft] = useState<CollabDraftPayload | null>(null);
  const [shareCopied, setShareCopied] = useState(false);
  const [projectId, setProjectId] = useState(() => {
    if (typeof window === 'undefined') {
      return 'default';
    }
    return readCollabProjectIdFromSearch(window.location.search);
  });
  const localDraftAtRef = useRef<number | undefined>(undefined);
  const localDraftSignatureRef = useRef<string | undefined>(undefined);
  const selfPeerId = self?.peerId ?? '';
  const selfPeerIdRef = useRef('');
  useEffect(() => {
    selfPeerIdRef.current = selfPeerId;
  }, [selfPeerId]);

  useEffect(() => {
    let live = true;
    void loadCollabStatus().then(next => {
      if (live) setStatus(next);
    });
    return () => {
      live = false;
    };
  }, []);

  const enabled = status?.enabled === true && status.ok;
  const projects = useMemo(
    () => (status?.enabled === true ? (status.projects ?? []) : []),
    [status]
  );
  // A project the server didn't list for this account: not joined (the server would refuse it).
  const roomRefused =
    projectId !== 'default' && !projects.some(project => project.id === projectId);

  const applyProjectId = useCallback((nextId: string) => {
    const room = normalizeCollabProjectId(nextId);
    setProjectId(room);
    setPeers([]);
    setSelf(null);
    setRemoteDraft(null);
    if (typeof window === 'undefined') {
      return;
    }
    const nextUrl = buildCollabShareUrl(
      `${window.location.pathname}${window.location.search}`,
      room,
      window.location.origin
    );
    window.history.replaceState(window.history.state, '', nextUrl);
  }, []);

  const copyShareLink = useCallback(async () => {
    if (typeof window === 'undefined') {
      return;
    }
    const shareUrl = buildCollabShareUrl(
      `${window.location.pathname}${window.location.search}`,
      projectId,
      window.location.origin
    );
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2000);
    } catch {
      setShareCopied(false);
    }
  }, [projectId]);

  // Join the room: the server says who this connection is (hello), then presence and drafts.
  useEffect(() => {
    if (typeof window === 'undefined' || !enabled || roomRefused) {
      return;
    }
    const source = new EventSource(`/api/collab?projectId=${encodeURIComponent(projectId)}`);
    source.addEventListener('hello', event => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as {
          peerId?: string;
          displayName?: string;
        };
        if (parsed.peerId) {
          setSelf({ peerId: parsed.peerId, displayName: parsed.displayName ?? '' });
        }
      } catch {
        // ignore
      }
    });
    source.addEventListener('presence', event => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as {
          peers?: CollabPresencePeer[];
        };
        if (parsed.peers) {
          setPeers(parsed.peers);
        }
      } catch {
        // ignore
      }
    });
    source.addEventListener('draft', event => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as CollabDraftPayload;
        setRemoteDraft(current =>
          shouldWarnRemoteDraft(localDraftAtRef.current, payload, selfPeerIdRef.current)
            ? payload
            : current
        );
      } catch {
        // ignore
      }
    });
    return () => {
      source.close();
      setSelf(null);
    };
  }, [enabled, projectId, roomRefused]);

  // Heartbeat with the server-issued id (the server sets the name).
  useEffect(() => {
    if (!selfPeerId) {
      return;
    }
    const beat = () => {
      void fetch('/api/collab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'presence', projectId, peer: { peerId: selfPeerId, tool } }),
      }).catch(() => undefined);
    };
    beat();
    const timer = window.setInterval(beat, 5000);
    return () => window.clearInterval(timer);
  }, [projectId, selfPeerId, tool]);

  useEffect(() => {
    if (draft == null && !draftFields) {
      return;
    }
    // Only a change of text is a local edit: a re-render (new `draftFields` object) is not (#350).
    const signature = collabDraftSignature(draft, draftFields);
    if (signature !== localDraftSignatureRef.current) {
      localDraftSignatureRef.current = signature;
      localDraftAtRef.current = Date.now();
    }
    if (!selfPeerId) {
      return;
    }
    const hasText =
      Boolean(draft?.trim()) || Object.values(draftFields ?? {}).some(value => value?.trim());
    // An empty page has nothing to share: no "Remote draft update" in the other tabs for it.
    if (!hasText) {
      return;
    }
    const changedFields = draftFields
      ? (Object.keys(draftFields).filter(key =>
          draftFields[key as keyof CollabDraftFields]?.trim()
        ) as (keyof CollabDraftFields)[])
      : undefined;
    const text =
      draft ?? draftFields?.hints ?? draftFields?.instruction ?? draftFields?.positive ?? '';
    const handle = window.setTimeout(() => {
      void fetch('/api/collab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'draft',
          projectId,
          peerId: selfPeerId,
          tool,
          draft: text,
          fields: draftFields,
          changedFields,
          ...(draftSources?.length ? { sources: draftSources } : {}),
        }),
      }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(handle);
  }, [draft, draftFields, draftSources, projectId, selfPeerId, tool]);

  const others = peers.filter(peer => peer.peerId !== selfPeerId);
  const roomLabel = useMemo(() => {
    if (projectId === 'default') {
      return 'My room';
    }
    return projects.find(project => project.id === projectId)?.name ?? 'Unknown project';
  }, [projectId, projects]);

  if (!enabled) {
    return null;
  }

  // Alone in the account's own room: a small link, not a room picker and share bar on every visit.
  if (!barOpen && others.length === 0 && projectId === 'default' && !remoteDraft) {
    return (
      <button
        type="button"
        className="ui-text-link self-start type-caption max-md:inline-flex max-md:min-h-8 max-md:items-center"
        data-testid="collab-open"
        onClick={() => setBarOpen(true)}
      >
        Collaborate…
      </button>
    );
  }

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-base)]/50 px-3 py-2 text-2xs text-[var(--text-muted)]"
      data-testid="collab-bar"
    >
      <span className="font-medium text-[var(--text-secondary)]">Live</span>
      <label className="flex items-center gap-1.5">
        <span className="sr-only">Collab room</span>
        <SelectInput
          aria-label="Collab room"
          className="!min-h-7 !py-0.5 !text-2xs"
          value={projectId}
          onChange={event => applyProjectId(event.target.value)}
        >
          <option value="default">My room</option>
          {projects.map(project => (
            <option key={project.id} value={project.id}>
              {project.name || 'Shared project'}
            </option>
          ))}
          {roomRefused ? <option value={projectId}>{roomLabel}</option> : null}
        </SelectInput>
      </label>
      {roomRefused ? (
        <span className="text-[var(--tint-warning-text)]" role="status">
          This project’s room isn’t open to your account.
        </span>
      ) : (
        <>
          {projectId !== 'default' ? (
            <Button
              variant="ghost"
              className="!min-h-7 px-2 text-3xs"
              onClick={() => void copyShareLink()}
            >
              {shareCopied ? 'Link copied' : 'Copy share link'}
            </Button>
          ) : null}
          {others.length === 0 ? (
            <span>Only you here</span>
          ) : (
            others.map(peer => (
              <span
                key={peer.peerId}
                data-testid="collab-peer"
                className="rounded-full border border-[var(--tint-success-border)] bg-[var(--tint-success-bg)] px-2 py-0.5 text-[var(--tint-success-text)]"
              >
                {peer.displayName}
                {peer.tool ? ` · ${peer.tool}` : ''}
              </span>
            ))
          )}
        </>
      )}
      {remoteDraft ? (
        <span className="flex flex-wrap items-center gap-2 text-[var(--tint-warning-text)]">
          Remote draft update
          {onApplyRemoteDraft ? (
            <Button
              variant="ghost"
              className="!min-h-7 px-2 text-3xs"
              onClick={() => {
                onApplyRemoteDraft(remoteDraft);
                setRemoteDraft(null);
                localDraftAtRef.current = remoteDraft.updatedAt;
              }}
            >
              Apply draft
            </Button>
          ) : null}
          <Button
            variant="underline"
            type="button"
            className="text-3xs underline underline-offset-auto opacity-80"
            onClick={() => setRemoteDraft(null)}
          >
            Dismiss
          </Button>
        </span>
      ) : null}
    </div>
  );
}
