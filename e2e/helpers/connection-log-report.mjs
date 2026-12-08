/**
 * Reads an e2e connection log (connection-log.mjs; issue #75) and prints:
 * - the server's closes by who closed them and who opened them, with idle times;
 * - any close by the server itself that is not an idle keep-alive timeout (idle under 5 s);
 * - each failed request beside both sides' record of its connection.
 * Usage: node connection-log-report.mjs <log>. Never fails the job: it only reports.
 */
import fs from 'node:fs';
import { closedByOf, joinedOpenerOf } from './connection-log-labels.mjs';

/** Node's keep-alive timeout (5 s); the server closes idle connections from here on (~6 s). */
const KEEP_ALIVE_MS = 5_000;

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.log(`No connection log at ${file || '(none given)'}.`);
  process.exit(0);
}

const records = fs
  .readFileSync(file, 'utf8')
  .split('\n')
  .filter(Boolean)
  .flatMap(line => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

// Who closed each connection, worked out again from the stored facts (a FIN seen, the socket's
// error), not the stored label: logs written before 'peer-reset' existed called a reset 'self'.
const closes = records
  .filter(r => r.event === 'close')
  .map(r => ({
    ...r,
    closedBy: closedByOf({
      peerEndedAt: r.peerEndedMsBeforeClose != null ? 1 : 0,
      error: r.error,
    }),
  }));
const clientCloses = closes.filter(r => r.side === 'client');
const serverCloses = closes
  .filter(r => r.side === 'server')
  .map(r => ({ ...r, opener: joinedOpenerOf(r, clientCloses) }));
const failed = records.filter(r => r.event === 'request-error');
const range = list => {
  const idle = list
    .map(r => r.idleMs)
    .filter(n => typeof n === 'number')
    .sort((a, b) => a - b);
  return idle.length ? ` idle ${idle[0]}–${idle[idle.length - 1]} ms` : '';
};

console.log(
  `Connections closed: ${serverCloses.length} on the server, ${clientCloses.length} on logged clients. ` +
    `Failed requests: ${failed.length}.`
);
const groups = new Map();
for (const r of serverCloses) {
  const key = `${r.closedBy} / ${r.opener}${r.error ? ` / ${r.error}` : ''}`;
  groups.set(key, [...(groups.get(key) || []), r]);
}
console.log('Server closes by who closed / who opened / socket error:');
for (const [key, list] of [...groups].sort()) console.log(`  ${key}: ${list.length}${range(list)}`);

const notIdle = serverCloses.filter(
  r => r.closedBy === 'self' && !(typeof r.idleMs === 'number' && r.idleMs >= KEEP_ALIVE_MS)
);
console.log(
  notIdle.length
    ? `Closed by the server, not an idle timeout: ${notIdle.length}`
    : 'Every close by the server itself was an idle keep-alive timeout.'
);
for (const r of notIdle) console.log(`  ${JSON.stringify(r)}`);

for (const error of failed) {
  console.log(
    `\n${new Date(error.t).toISOString()} ${error.method} ${error.path}: ${error.code}` +
      `${error.via ? ` (${error.via}, ${error.opener}, ran ${error.ranMs} ms)` : ''}`
  );
  console.log(`  client: ${JSON.stringify(error)}`);
  if (!error.clientPort) continue;
  for (const record of closes.filter(
    r => r.clientPort === error.clientPort && Math.abs(r.t - error.t) < 120_000
  )) {
    console.log(`  ${record.side} close: ${JSON.stringify(record)}`);
  }
}

// The browser's resets beside the test's page events (E2E_PAGE_LOG=1, page-event-log.mjs). A
// reset is logged when the server next writes and finds the connection gone, so after the drop.
// For each: the nearest page event (a navigation's start or commit, a page or context closing)
// and its gap (reset minus event), and the browser's own abort of the same request (ERR_ABORTED,
// same path, up to 600 ms before), which Chromium reports as the old page's requests are dropped.
const MATCH_MS = 50;
const ABORT_WINDOW_MS = 600;
const PAGE_EVENTS = [
  'page-navigating',
  'page-navigated',
  'page-close',
  'context-closing',
  'context-close',
];
const pageEvents = records.filter(r => PAGE_EVENTS.includes(r.event));
const aborts = records.filter(r => r.event === 'page-request-failed');
const resets = serverCloses.filter(
  r => r.closedBy === 'peer-reset' && r.opener === 'browser/other'
);
if (pageEvents.length && resets.length) {
  const nearestTo = (list, t) =>
    list.reduce((best, r) => (!best || Math.abs(r.t - t) < Math.abs(best.t - t) ? r : best), null);
  let near = 0;
  let aborted = 0;
  console.log(`\nBrowser resets beside page events (gap = reset minus event):`);
  for (const reset of resets) {
    const event = nearestTo(pageEvents, reset.t);
    const gap = reset.t - event.t;
    if (Math.abs(gap) <= MATCH_MS) near += 1;
    const path = (reset.lastRequest || '').split(' ')[1];
    const abort = aborts
      .filter(r => r.url === path && reset.t - r.t >= 0 && reset.t - r.t <= ABORT_WINDOW_MS)
      .pop();
    const abortEvent = abort && nearestTo(pageEvents, abort.t);
    if (abort) aborted += 1;
    console.log(
      `  ${new Date(reset.t).toISOString()} ${reset.error} ${reset.lastRequest}: nearest ` +
        `${event.event} ${event.url || ''} ${gap >= 0 ? '+' : ''}${gap} ms` +
        (abort
          ? `; the browser aborted it ${reset.t - abort.t} ms before (${abort.failure}), ` +
            `${abort.t - abortEvent.t} ms from ${abortEvent.event} ${abortEvent.url || ''}`
          : '')
    );
  }
  console.log(
    `${near} of ${resets.length} browser resets within ${MATCH_MS} ms of a page event; ` +
      `${aborted} with the browser's own abort of the same request before them.`
  );
}
