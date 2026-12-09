import { removeCreatedE2eDataDir } from './helpers/data-dir';

/** The run's own data folder goes when the run ends (its server is stopped right after). */
export default async function globalTeardown(): Promise<void> {
  removeCreatedE2eDataDir();
}
