'use client';

import Link from 'next/link';
import { settingsTabHref } from '@/lib/settings/nav';
import {
  recheckRenderBackend,
  RENDER_BACKEND_OFFLINE_MESSAGE,
  useRenderBackend,
} from '@/lib/engine/render-backend-status';
import { ADDRESS_NOT_CONFIGURED_TEXT } from '@/lib/server/url-safety';

/**
 * Top-of-page notice while nothing can render (ComfyUI unreachable): says so in plain words and
 * that the work is kept, with a way to fix it. Queue / Animate buttons are disabled meanwhile.
 */
export default function RenderOfflineBanner() {
  const { state, comfyUrl, error } = useRenderBackend();
  if (state !== 'offline') return null;
  // A refused address was never contacted: its own words name it and say so, without "tried".
  const refused = Boolean(error?.includes(ADDRESS_NOT_CONFIGURED_TEXT));
  return (
    <div
      role="status"
      data-testid="render-offline-banner"
      className="mx-auto mb-3 mt-2 flex w-full max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--radius-md)] border border-[var(--tint-danger-border)] bg-[var(--tint-danger-bg)] px-4 py-3"
    >
      <div className="min-w-0 flex-1 basis-64">
        <p className="type-body font-medium text-[var(--tint-danger-text)]">ComfyUI is offline</p>
        <p className="type-caption text-[var(--text-secondary)]">
          {RENDER_BACKEND_OFFLINE_MESSAGE}
        </p>
        {refused ? (
          <p className="type-caption text-[var(--text-muted)]" data-testid="render-offline-detail">
            {error}
          </p>
        ) : comfyUrl ? (
          <p className="type-caption text-[var(--text-muted)]" data-testid="render-offline-detail">
            The server tried <code className="break-all">{comfyUrl}</code>
            {error ? <> — {error}</> : null}
          </p>
        ) : null}
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        <button
          type="button"
          className="ui-btn-secondary min-h-[44px]! px-3 py-1.5 text-xs"
          data-testid="render-offline-retry"
          onClick={recheckRenderBackend}
        >
          Check again
        </button>
        <Link
          href={settingsTabHref('overview')}
          className="ui-btn-ghost min-h-[44px]! px-3 py-1.5 text-xs"
        >
          Connection settings
        </Link>
      </div>
    </div>
  );
}
