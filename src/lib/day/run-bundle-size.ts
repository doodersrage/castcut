/**
 * Plain-words explanation when a server run's frozen data exceeds RUN_BUNDLE_JSON_MAX (Part of #823).
 * Pure and safe on both client and server; does not change the limit or what is sent.
 */
const DEFAULT_MAX_CHARS = 4_000_000;

const fmtMb = (chars: number) => `${(chars / 1_000_000).toFixed(1)} MB`;

function jsonLen(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

export function describeOversizedRunBundle(
  bundle: unknown,
  maxChars: number = DEFAULT_MAX_CHARS
): string {
  const total = jsonLen(bundle);
  const parts: Array<{ label: string; size: number }> = [];
  if (bundle && typeof bundle === 'object') {
    const obj = bundle as Record<string, unknown>;
    const page =
      obj.page && typeof obj.page === 'object' ? (obj.page as Record<string, unknown>) : undefined;
    const candidates: Array<[string, unknown]> = [
      ['locations', page?.locations],
      ['gallery', page?.gallery],
      ['scenes', page?.sceneTool],
      ['queue settings', obj.queue],
      ['cast', obj.cast],
      ['pose library', page?.poseLibrary],
      ['scripts', obj.scenes],
    ];
    for (const [label, value] of candidates) {
      const size = jsonLen(value);
      if (size > 0) parts.push({ label, size });
    }
  }
  const top = parts
    .sort((a, b) => b.size - a.size)
    .slice(0, 3)
    .map(part => `${part.label} (${fmtMb(part.size)})`)
    .join(', ');
  const breakdown = top ? `. Biggest parts: ${top}` : '';
  return `This run’s data is too large (${fmtMb(total)}, limit ${fmtMb(maxChars)})${breakdown}`;
}

export function describeOversizedQueueSettings(
  bundle: unknown,
  maxChars: number = DEFAULT_MAX_CHARS
): string {
  const total = jsonLen(bundle);
  const queueSize =
    bundle && typeof bundle === 'object' ? jsonLen((bundle as Record<string, unknown>).queue) : 0;
  const queueNote = queueSize > 0 ? ` (${fmtMb(queueSize)})` : '';
  return `This run’s data is too large (${fmtMb(total)}, limit ${fmtMb(maxChars)}). It was kept without its queue settings${queueNote}, so the server can’t render it`;
}

export function isOversizedRunBundleMessage(message: string): boolean {
  return message.startsWith('This run’s data is too large');
}
