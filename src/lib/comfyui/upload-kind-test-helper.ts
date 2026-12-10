/**
 * What kind of picture an upload was named as — the words the engines read from a name
 * ("day-pose-guide-cook", "day-vacation-face", "day-partner-vl"). A word counts only when a "-",
 * "." or the end follows it, so a content hash's leading letters ("…-cook-e2a1…") aren't read as
 * one. A picture with no name of its own (the page's prompt-studio-…, the server's castcut-run-…)
 * is "unnamed". Test-only (no app code reads it). The upload stubs name what they accept by it (e2e/scene.spec.ts,
 * src/lib/day/run-take-server.test.ts), so the golden take requests record each picture's kind.
 */
export function uploadKind(name: string | undefined): string {
  const leaf = (name?.split(/[\\/]/).pop() ?? '').replace(/^e2e-upload-/, '');
  const words = /^[a-z0-9]+(?:-[a-z]+(?=-|\.|$))*/i.exec(leaf)?.[0] ?? '';
  return !words || /^(?:castcut-run|prompt-studio)$/.test(words) ? 'unnamed' : words;
}
