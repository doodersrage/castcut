import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { RETRY_LOG_PREFIX } from './read-retry';

/**
 * Counts the read retries of a run (read-retry.ts, #75) from the tests' output and prints the
 * count at the end, with each retry's line and test: "e2e read retries: N". In CI (CI=true), a
 * count above 0 also prints a GitHub ::warning:: line, so it shows on the run's summary. Runs
 * beside the usual reporter; it prints nothing else.
 */
export default class ReadRetryReporter implements Reporter {
  private readonly retries: string[] = [];

  printsToStdio(): boolean {
    return false;
  }

  onStdOut(chunk: string | Buffer, test: void | TestCase, _result: void | TestResult): void {
    for (const line of chunk.toString().split('\n')) {
      const at = line.indexOf(RETRY_LOG_PREFIX);
      if (at < 0) continue;
      this.retries.push(
        `${line.slice(at).trim()}${test ? ` (${test.titlePath().slice(1).join(' › ')})` : ''}`
      );
    }
  }

  onEnd(_result: FullResult): void {
    console.log(`\ne2e read retries: ${this.retries.length}`);
    for (const line of this.retries) console.log(`  ${line}`);
    // On GitHub Actions, a retry also shows on the run's summary page.
    if (this.retries.length > 0 && process.env.CI === 'true') {
      console.log(
        `::warning title=e2e read retries::${this.retries.length} test read(s) sent again after a dropped connection (#75); see "e2e read retries" in the log.`
      );
    }
  }
}
