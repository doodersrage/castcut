/**
 * Reads an e2e connection log (connection-log.mjs; issue #75) and prints each failed request
 * beside both sides' record of its connection. Usage: node connection-log-report.mjs <log>.
 * Never fails the job: it only reports.
 */
import fs from 'node:fs';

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

const closes = records.filter(r => r.event === 'close');
const failed = records.filter(r => r.event === 'request-error');
const serverSelf = closes.filter(r => r.side === 'server' && r.closedBy === 'self');
const idle = serverSelf
  .map(r => r.idleMs)
  .filter(n => typeof n === 'number')
  .sort((a, b) => a - b);
console.log(
  `Connections closed: ${closes.filter(r => r.side === 'server').length} on the server, ` +
    `${closes.filter(r => r.side === 'client').length} on the test clients; ` +
    `the server closed ${serverSelf.length} itself` +
    (idle.length ? ` (idle ${idle[0]}–${idle[idle.length - 1]} ms)` : '') +
    `. Failed requests: ${failed.length}.`
);

for (const error of failed) {
  console.log(`\n${new Date(error.t).toISOString()} ${error.method} ${error.path}: ${error.code}`);
  console.log(`  client: ${JSON.stringify(error)}`);
  for (const record of closes.filter(
    r => r.clientPort === error.clientPort && Math.abs(r.t - error.t) < 120_000
  )) {
    console.log(`  ${record.side} close: ${JSON.stringify(record)}`);
  }
}
