/** What a restore says of files it didn't write, or wrote but can't check. Counts, never names. */
import { tooLargeLeftOutMessage } from './backup-left-out-notes';

const count = (value: number, one: string, many = `${one}s`) =>
  `${value} ${value === 1 ? one : many}`;
const were = (value: number) => (value === 1 ? 'was' : 'were');

export type RestoreLeft = {
  /** Pictures here with other content than the archive's: those here were kept. */
  differ: number;
  /** Pictures only a small copy is here of, and not the archive's. */
  onlySmall: number;
  /** Files by a name the app doesn't use. */
  unknownNames: number;
  /** Details that couldn't be read, or are of no picture. */
  details: number;
  /** A face lock in a Cast bundle. */
  faceLock: boolean;
  /** Pictures that couldn't be written. */
  notWritten: number;
  /** Files written that no check can read. */
  tooLarge: number;
};

export function restoreLeftNote(left: RestoreLeft, bundle: boolean): string {
  const { differ, onlySmall, unknownNames, details, notWritten } = left;
  const one = differ === 1;
  return [
    // The Cast names its pictures by address, and at that address is the one here.
    differ > 0
      ? `${count(differ, 'picture')} here ${one ? 'differs' : 'differ'} from the ${bundle ? 'bundle' : 'backup'}. Yours ${were(differ)} kept${bundle ? `, so this Cast shows ${one ? 'it' : 'them'} instead of its own` : ''}.`
      : '',
    onlySmall > 0
      ? `Of ${count(onlySmall, 'picture')} only a small copy is here, and it can’t be told to be of the original in the file. ${onlySmall === 1 ? 'Its original was' : 'Their originals were'} not restored.`
      : '',
    unknownFilesNote(unknownNames),
    details > 0
      ? `The details of ${count(details, 'picture')} in it were left out: they couldn’t be read, or have no picture with them.`
      : '',
    left.faceLock ? 'The face lock in it was left out: importing a Cast never changes yours.' : '',
    notWritten > 0
      ? `${count(notWritten, 'picture')} could not be written, so ${notWritten === 1 ? 'it was' : 'they were'} not restored. Restore this file again.`
      : '',
    tooLargeLeftOutMessage(left.tooLarge),
  ]
    .filter(Boolean)
    .join(' ');
}

/** Files left out for their name; '' for none. */
export function unknownFilesNote(files: number): string {
  return files > 0
    ? `${count(files, 'file')} ${were(files)} left out: ${files === 1 ? 'its name isn’t' : 'their names aren’t'} one Castcut gives a kept file.`
    : '';
}
