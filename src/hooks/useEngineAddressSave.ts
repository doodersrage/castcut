'use client';

import { useCallback, useRef, useState } from 'react';
import {
  saveEngineAddressOnServer,
  type EngineAddressKind,
} from '@/lib/engine/engine-address-client';

/**
 * Save a Settings engine address on the server when the field is left (blur or Enter): the
 * server uses only addresses it is configured with. `status` is the line under the field.
 */
export function useEngineAddressSave(kind: EngineAddressKind) {
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const lastSaved = useRef<string | null>(null);

  const save = useCallback(
    async (raw: string) => {
      const url = raw.trim();
      if (!url || url === lastSaved.current) {
        return;
      }
      const result = await saveEngineAddressOnServer(kind, url);
      if (result.ok) {
        lastSaved.current = url;
        setStatus({ ok: true, text: `Saved on the server: Castcut may use ${url}.` });
      } else {
        setStatus({ ok: false, text: result.error });
      }
    },
    [kind]
  );

  return { status, save };
}
