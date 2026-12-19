'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { ButtonLink } from '@/components/ui/Button';
import { StepButton } from '@/components/ui/clickables';
import { FieldError } from '@/components/ui/Field';
import { scriptPagePath } from '@/lib/day/scene-links';
import { SCENE_SCRIPTS_CHANGED_EVENT } from '@/lib/day/scene-script-store';
import { syncSceneScriptsWithServer } from '@/lib/day/scene-script-store-client';
import type { RoleplayToolCache } from '@/lib/play/settings';
import { storyScriptLinkFor } from '@/lib/story/script-link';
import {
  linkedStoryScriptId,
  saveStoryAsScript,
  storyScenesNotInScript,
} from '@/lib/story/story-to-script';
import type { StoryNotCarried } from '@/lib/day/story-as-script';

type Props = {
  toolSettings: RoleplayToolCache;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  /** The page's Cast (the save prefers the Cast each Story scene is stamped with). */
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
 * take of its shot — nothing re-rendered. Once taken, "Open its script", with the scenes played
 * since counted (adding them is a later step). The story stays as it is.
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
  const [note, setNote] = useState<string | null>(null);
  // The scripts store is the browser's: read once mounted, and again when it changes — the
  // server's copy merged in (taken on another device), or a script deleted on Script.
  const mounted = useSyncExternalStore(noSubscribe, isClient, isServer);
  const [scriptsSeen, setScriptsSeen] = useState(0);
  useEffect(() => {
    const read = () => setScriptsSeen(n => n + 1);
    window.addEventListener(SCENE_SCRIPTS_CHANGED_EVENT, read);
    void syncSceneScriptsWithServer().catch(() => undefined);
    return () => window.removeEventListener(SCENE_SCRIPTS_CHANGED_EVENT, read);
  }, []);
  const story = toolSettings.story;
  const scriptLink = toolSettings.scriptLink;
  const linked = useMemo(() => {
    void scriptsSeen;
    if (!mounted) return null;
    const scriptId = linkedStoryScriptId({ story, scriptLink });
    const link = storyScriptLinkFor(scriptLink, story);
    return scriptId && link ? { castId: link.castId, scriptId } : null;
  }, [mounted, scriptsSeen, story, scriptLink]);
  const notInScript = linked ? storyScenesNotInScript({ story, scriptLink }) : 0;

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
        {notInScript > 0 ? (
          <p
            className="type-caption self-center text-[var(--text-muted)]"
            data-testid="story-scenes-not-in-script"
          >
            {notInScript} scene{notInScript === 1 ? ' isn’t' : 's aren’t'} in its script yet
          </p>
        ) : null}
        {note ? (
          <p
            role="status"
            className="type-caption text-[var(--text-muted)]"
            data-testid="story-to-script-note"
          >
            {note}
          </p>
        ) : null}
      </>
    );
  }

  const take = async () => {
    setError(null);
    setTaking(true);
    try {
      const result = await saveStoryAsScript({ toolSettings, castId, adultEnabled });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      updateToolSettings({ scriptLink: result.link });
      const leftOut = leftOutLine(result.notCarried, result.held);
      // Something to say first: stay, with the link; else straight to the script.
      if (leftOut) setNote(`Taken to Script. ${leftOut}.`);
      else router.push(scriptHref(result.castId, result.scriptId));
    } catch (caught) {
      setError(
        `Couldn’t take it to Script: ${caught instanceof Error ? caught.message : String(caught)}`
      );
    } finally {
      setTaking(false);
    }
  };

  return (
    <>
      <StepButton
        busy={busy}
        loading={taking}
        loadingLabel="Taking it to Script"
        disabledReason={
          story?.length ? null : 'The story has no scenes yet. It can be taken once it has one.'
        }
        title="Make this story a script: each scene’s still becomes its shot, nothing is re-rendered"
        onClick={() => void take()}
        className={width}
        testId="story-take-to-script"
      >
        Take this to Script
      </StepButton>
      {error ? (
        <div role="alert" data-testid="story-to-script-error">
          <FieldError>{error}</FieldError>
        </div>
      ) : null}
    </>
  );
}
