import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { basename } from 'node:path';

/**
 * The time each spec file took in a run (every attempt, retries included), printed at the end:
 * "e2e spec time: 123.4s scene.spec.ts", slowest first. CI splits the full suite across machines
 * by these times (scripts/e2e-shards.mjs): a shard that grows past the others is rebalanced from
 * the numbers in its log. Runs beside the usual reporter; it prints nothing else.
 */
export default class SpecTimeReporter implements Reporter {
  private readonly seconds = new Map<string, number>();

  printsToStdio(): boolean {
    return false;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const file = basename(test.location.file);
    this.seconds.set(file, (this.seconds.get(file) ?? 0) + result.duration / 1000);
  }

  onEnd(_result: FullResult): void {
    const rows = [...this.seconds].sort((a, b) => b[1] - a[1]);
    if (rows.length === 0) return;
    const total = rows.reduce((sum, [, s]) => sum + s, 0);
    console.log(`\ne2e spec times: ${rows.length} files, ${total.toFixed(1)}s in tests`);
    for (const [file, s] of rows) console.log(`e2e spec time: ${s.toFixed(1)}s ${file}`);
  }
}
