import fs from 'node:fs';
import path from 'node:path';
import { resolveQueueExportDir } from './export-store';

export type QueueArtifactPayload = {
  prompt: string;
  negativePrompt?: string;
  promptId?: string;
  comfyUrl?: string;
  workflow?: Record<string, unknown>;
  sidecar?: Record<string, unknown>;
};

export function isQueueArtifactExportEnabled(): boolean {
  try {
    return Boolean(resolveQueueExportDir());
  } catch {
    return false;
  }
}

function exportDir(): string {
  const dir = resolveQueueExportDir();
  if (!dir) {
    throw new Error('COMFYUI_QUEUE_EXPORT_DIR is not configured.');
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeQueueArtifact(payload: QueueArtifactPayload): string | null {
  let configured: string | null;
  try {
    configured = resolveQueueExportDir();
  } catch (error) {
    // A saved folder the server won't use (outside the data folder): say so on every skipped
    // export, so it doesn't stop quietly.
    console.warn(
      `[queue-export] Export skipped: ${error instanceof Error ? error.message : 'the export folder is not usable.'}`
    );
    return null;
  }
  if (!configured) {
    return null;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  // The id names a folder: keep it to one plain path segment.
  const id =
    payload.promptId
      ?.trim()
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^\.+/, '') || stamp;
  const base = path.join(exportDir(), `queue-${id}`);
  fs.mkdirSync(base, { recursive: true });

  fs.writeFileSync(
    path.join(base, 'sidecar.json'),
    JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        prompt: payload.prompt,
        negativePrompt: payload.negativePrompt,
        promptId: payload.promptId,
        comfyUrl: payload.comfyUrl,
        ...(payload.sidecar ?? {}),
      },
      null,
      2
    ),
    'utf8'
  );

  if (payload.workflow) {
    fs.writeFileSync(
      path.join(base, 'workflow.json'),
      JSON.stringify(payload.workflow, null, 2),
      'utf8'
    );
  }

  return base;
}
