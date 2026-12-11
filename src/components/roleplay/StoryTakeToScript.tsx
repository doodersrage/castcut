'use client';

import { useMemo, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { Button, ButtonLink } from '@/components/ui/Button';
import { FieldError } from '@/components/ui/Field';
import { scriptPagePath } from '@/lib/day/scene-links';
import type { RoleplayToolCache } from '@/lib/play/settings';
import { storyScriptLinkFor } from '@/lib/story/script-link';
import { linkedStoryScriptId, saveStoryAsScript } from '@/lib/story/story-to-script';
import type { StoryNotCarried } from '@/lib/day/story-as-script';

type Props = {
  toolSettings: RoleplayToolCache;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  /** The Cast the story's film is (the Story's Cast). */
  castId: string;
  adultEnabled: boolean;
  busy?: boolean;
  /** Full width (the phone's column of buttons). */
  block?: boolean;
};

const noSubscribe = () => () => {};
const isClient = () => true;
const isServer = () => false;

function scriptHref(castId: string, scriptId: string): string {
  return `${scriptPagePath()}?${new URLSearchParams({ character: castId, script: scriptId }).toString()}`;
}

/** What wasn't taken, in a line: "2 pictures left out: still of “Rain” (withheld), …". */
function leftOutLine(notCarried: readonly StoryNotCarried[], held: number): string {
  const parts: string[] = [];
  if (held) {
    parts.push(
      `${held} take${held === 1 ? ' is' : 's are'} still at the adult check: ${held === 1 ? 'it joins' : 'they join'} the shot if the check passes`
    );
  }
  if (notCarried.length) {
    const named = notCarried
      .slice(0, 3)
      .map(item => `${item.what} of “${item.title}” (${item.why})`)
      .join('; ');
    const more = notCarried.length > 3 ? `; and ${notCarried.length - 3} more` : '';
    parts.push(
      `${notCarried.length} picture${notCarried.length === 1 ? '' : 's'} left out: ${named}${more}`
    );
  }
  return parts.join('. ');
}

/**
 * "Take this to Script" (Story brief item 1): the story as a script, each scene's still the kept
 * take of its shot — nothing re-rendered. Once taken, "Open its script". The story stays as it is.
 */
export default function StoryTakeToScript({
  toolSettings,
  updateToolSettings,
  castId,
  adultEnabled,
  busy = false,
  block = false,
}: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [taking, setTaking] = useState(false);
  const [note, setNote] = useState<{ text: string; href: string } | null>(null);
  // The scripts store is the browser's: read once mounted (none on the server's render).
  const mounted = useSyncExternalStore(noSubscribe, isClient, isServer);
  const story = toolSettings.story;
  const scriptLink = toolSettings.scriptLink;
  const linked = useMemo(() => {
    if (!mounted) return null;
    const scriptId = linkedStoryScriptId({ story, scriptLink });
    const link = storyScriptLinkFor(scriptLink, story);
    return scriptId && link ? { castId: link.castId, scriptId } : null;
  }, [mounted, story, scriptLink]);

  const width = block ? 'w-full justify-center' : undefined;
  if (linked) {
    return (
      <>
        <ButtonLink
          href={scriptHref(linked.castId, linked.scriptId)}
          variant="secondary"
          className={width}
          data-testid="story-open-script"
        >
          Open its script →
        </ButtonLink>
        {note ? (
          <p className="type-caption text-[var(--text-muted)]" data-testid="story-to-script-note">
            {note.text}
          </p>
        ) : null}
      </>
    );
  }

  const take = async () => {
    setError(null);
    setTaking(true);
    const result = await saveStoryAsScript({ toolSettings, castId, adultEnabled }).finally(() =>
      setTaking(false)
    );
    if (!result.ok) {
      setError(result.message);
      return;
    }
    updateToolSettings({ scriptLink: result.link });
    const href = scriptHref(result.castId, result.scriptId);
    const leftOut = leftOutLine(result.notCarried, result.held);
    // Something to say first: stay, with the link; else straight to the script.
    if (leftOut) setNote({ text: `Taken to Script. ${leftOut}.`, href });
    else router.push(href);
  };

  return (
    <>
      <Button
        variant="secondary"
        disabled={busy || taking || !story?.length || !castId}
        title={
          !castId
            ? 'Save this story to Cast first'
            : 'Make this story a script: each scene’s still becomes its shot, nothing is re-rendered'
        }
        loading={taking}
        loadingLabel="Taking it to Script"
        onClick={() => void take()}
        className={width}
        data-testid="story-take-to-script"
      >
        Take this to Script
      </Button>
      {error ? (
        <div data-testid="story-to-script-error">
          <FieldError>{error}</FieldError>
        </div>
      ) : null}
    </>
  );
}
