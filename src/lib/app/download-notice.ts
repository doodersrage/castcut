/**
 * A download started from the page says what happened instead of failing silently: what it left
 * out (its note), or why it was refused (its error) — the picture check holding a picture, the
 * server giving no answer. Pure (tests).
 */

/** Run a download; the refusal's words, or null when it went. */
export async function downloadRefusal(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return error instanceof Error && error.message.trim()
      ? error.message
      : 'Could not download it.';
  }
}

/**
 * Run a download that reports what it left out (`message`): `say` gets that note (null when
 * nothing was left out), `fail` the refusal's words.
 */
export async function runDownloadWithNotice(
  run: () => Promise<{ message?: string }>,
  say: (note: string | null) => void,
  fail: (message: string) => void,
  fallback = 'Could not download it.'
): Promise<void> {
  say(null);
  try {
    const result = await run();
    say(result.message?.trim() ? result.message.trim() : null);
  } catch (error) {
    fail(error instanceof Error && error.message.trim() ? error.message : fallback);
  }
}
