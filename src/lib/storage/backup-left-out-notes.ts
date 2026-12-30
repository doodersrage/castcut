/**
 * What a Pictures backup, a ZIP or a restore says it left out, in words the server writes: apart from
 * untraced-waiting.ts, which pages load.
 */

/** Kept pictures with no Gallery entry that something still uses: their check was started. */
export function keptWaitingWithoutEntryMessage(count: number): string {
  if (count <= 0) return '';
  const one = count === 1;
  return (
    `${count} ${one ? 'picture waits for its' : 'pictures wait for their'} check. ` +
    `Make the backup again later to include ${one ? 'it' : 'them'}.`
  );
}

/** … that nothing uses any more: no check is started for them. `then`: said by a restore. */
export function keptUnusedLeftOutMessage(count: number, then = false): string {
  if (count <= 0) return '';
  const one = count === 1;
  const files =
    `${count.toLocaleString('en-US')} ${one ? 'file of a take that is' : 'files of takes that are'} ` +
    `no longer in the Gallery ${one ? 'was' : 'were'} left out`;
  return then
    ? `${files} when this backup was made.`
    : `${files}. ${one ? 'It is' : 'They are'} still on this computer.`;
}

/** … because no check can read them (kept-copy-server.ts KeptNotes); '' for none. */
export function tooLargeLeftOutMessage(count: number): string {
  if (count <= 0) return '';
  return count === 1
    ? '1 file is too large to be checked (over 2 GB). It stays in the app.'
    : `${count} files are too large to be checked (over 2 GB). They stay in the app.`;
}
