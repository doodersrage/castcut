/** How long a loop works before the server's other requests get their turn. */
const WORK_MS = 50;

/**
 * For a loop over thousands of entries that hardly ever waits: awaited between two entries, it lets
 * the server's other requests have their turn once the loop has worked for WORK_MS. What
 * a loop knows from before may have changed by then: ask again for what matters.
 */
export function givingWay(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < WORK_MS) return;
    await new Promise(resolve => setImmediate(resolve));
    since = performance.now();
  };
}
