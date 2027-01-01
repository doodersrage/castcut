'use client';

import { useSyncExternalStore } from 'react';
import {
  getSceneScriptServerStatus,
  sceneScriptNotOnServerMessage,
  subscribeSceneScriptServerStatus,
} from '@/lib/day/scene-script-store-client';

const EMPTY = { count: 0, refused: 0, unreachable: 0, removed: 0, names: [], ids: [] };

/** Shows a plain-language notice while any script is only in this browser (#926). */
export function ScriptNotOnServerNotice({
  className = '',
  showNames = false,
}: {
  className?: string;
  showNames?: boolean;
}) {
  const status = useSyncExternalStore(
    subscribeSceneScriptServerStatus,
    getSceneScriptServerStatus,
    () => EMPTY
  );
  const message = sceneScriptNotOnServerMessage(status, { showNames });
  if (!message) return null;
  return (
    <p
      className={`type-caption text-[var(--tint-warning-text)] ${className}`.trim()}
      role="status"
      data-testid="script-not-on-server-notice"
    >
      {message}
    </p>
  );
}
