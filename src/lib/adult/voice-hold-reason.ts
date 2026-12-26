/**
 * What a refusal says of shots held only because the clip their voice came from is
 * (voice-hold-reason-server.ts works that out). Words only: no server imports.
 */

export type VoiceHold = 'waiting' | 'withheld';

/** Where the media would go, and what takes it out: a cut's shots, or a ZIP's takes. */
type Place = 'cut' | 'zip';

function sentence(hold: VoiceHold, said: string, count: number, place: Place): string {
  const one = count === 1;
  const again = `choose another clip under Cast → Voice and make ${one ? 'this shot' : 'these shots'} again.`;
  const out = `Or ${place === 'zip' ? 'leave' : 'take'} ${one ? 'it' : 'them'} out of the ${place === 'zip' ? 'ZIP' : 'cut'}.`;
  const voice = one ? 'its voice comes from a clip' : 'their voices come from clips';
  if (hold === 'withheld') {
    return `${said} can't leave: ${voice} the adult check withheld. ${again[0]!.toUpperCase()}${again.slice(1)} ${out}`;
  }
  return (
    `${said} ${one ? 'is' : 'are'} waiting: ${voice} the adult check hasn't passed yet. ` +
    `${one ? 'It can leave by itself once that clip passes' : 'They can leave by themselves once those clips pass'}` +
    `${place === 'zip' ? ': make the ZIP again then' : ''}. Or ${again} ${out}`
  );
}

/** "This film can't leave the app. 1 shot (Talk) is waiting: its voice comes from a clip …" */
export function voiceHeldShotsMessage(
  shots: readonly { title: string; hold: VoiceHold }[],
  what = 'film'
): string {
  const said = (['withheld', 'waiting'] as const).flatMap(hold => {
    const titles = shots.filter(shot => shot.hold === hold).map(shot => shot.title);
    if (titles.length === 0) return [];
    const more = titles.length > 6 ? ` and ${titles.length - 6} more` : '';
    const named = `${titles.length} shot${titles.length === 1 ? '' : 's'} (${titles.slice(0, 6).join(', ')}${more})`;
    return [sentence(hold, named, titles.length, 'cut')];
  });
  return [`This ${what} can't leave the app.`, ...said].join(' ');
}

/** The same of a ZIP's takes. */
export function voiceHeldTakesMessage(holds: readonly VoiceHold[]): string {
  const said = (['withheld', 'waiting'] as const).flatMap(hold => {
    const count = holds.filter(each => each === hold).length;
    return count > 0
      ? [sentence(hold, `${count} take${count === 1 ? '' : 's'} in it`, count, 'zip')]
      : [];
  });
  return ["This ZIP can't leave the app.", ...said].join(' ');
}
