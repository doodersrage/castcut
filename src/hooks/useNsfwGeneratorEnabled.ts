'use client';

import { useEffect, useState } from 'react';
import { fetchNsfwGeneratorStatus } from '@/lib/adult/nsfw-generator-nav';
import { isNsfwGeneratorEnabledClient } from '@/lib/adult/nsfw-generator-env';

/** Waits between tries when /api/health could not be read (a slow start, a proxy hiccup). */
const UNCHECKED_RETRY_MS = [2_000, 5_000] as const;

export type NsfwGeneratorStatus = {
  enabled: boolean;
  /** True once the answer will not change (client flag already on, or the health check settled). */
  ready: boolean;
  /**
   * False when the server's answer could not be read, after its retries: `enabled` false then
   * means "not known", not "off".
   */
  checked: boolean;
};

/**
 * Resolves env-gated adult content from the build-time public flag, or from
 * PROMPT_NSFW_GENERATOR_ENABLED via /api/health when that flag was not inlined (a prebuilt image
 * with the flag set at runtime). A health answer that can't be read is tried again twice.
 */
export function useNsfwGeneratorStatus(): NsfwGeneratorStatus {
  const clientOn = isNsfwGeneratorEnabledClient();
  const [status, setStatus] = useState<NsfwGeneratorStatus>({
    enabled: clientOn,
    ready: clientOn,
    checked: clientOn,
  });

  useEffect(() => {
    if (clientOn) {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (tries: number) => {
      void fetchNsfwGeneratorStatus().then(next => {
        if (cancelled) return;
        if (!next.checked && tries < UNCHECKED_RETRY_MS.length) {
          timer = setTimeout(() => attempt(tries + 1), UNCHECKED_RETRY_MS[tries]);
          return;
        }
        setStatus({ enabled: next.enabled, ready: true, checked: next.checked });
      });
    };
    attempt(0);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [clientOn]);

  return status;
}

/** Resolves env-gated adult generator visibility from client env or /api/health. */
export function useNsfwGeneratorEnabled(): boolean {
  return useNsfwGeneratorStatus().enabled;
}
