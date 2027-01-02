'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
} from 'react';
import { sayDraftGone } from '@/hooks/useRoleplayLookPackDeepLink';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '@/lib/play/settings';
import { loadToolSettings } from '@/lib/settings/cache';
import { subscribeStoryList } from '@/lib/storage/story-list-complete';
import { getSyncStatus, subscribeSyncStatus } from '@/lib/storage/sync-status';
import { askForSavedStory, firstSceneNeedsServer } from '@/lib/story/first-scene-check';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { lookingForStory, storyNotChecked } from '@/lib/story/story-notices';
import {
  ROLEPLAY_LIBRARY_UPDATED_EVENT,
  castOfStorySession,
  newerSavedScenes,
  noteServerStory,
  noteStoryOpened,
  storyDraftFromServer,
  storyWaitsForServer,
} from '@/lib/story/roleplay-library';

const SAY_LOOKING_AFTER_MS = 500;
/** Then Story says so. The request runs on: a slow answer still counts. */
const SAY_NO_ANSWER_AFTER_MS = 10_000;

type Answer = { id: string; kind: 'asking' | 'looking' | 'no-answer' | 'none'; at: number };

/** One question to the server: its requests still out, and its timers. */
type Question = { id: string; out: number; timers: number[] };
function stopTimers(question: Question): void {
  question.timers.splice(0).forEach(timer => window.clearTimeout(timer));
}
function countRequest(question: Question, by: 1 | -1): void {
  question.out += by;
}

export type StoryFirstScene = {
  /** The open story. */
  storyId: string;
  /** A first scene can't be written yet. */
  waiting: boolean;
  /** What to say about it, if anything. */
  line: string | null;
  /** Ask the server again; null while it is being asked. */
  tryAgain: (() => void) | null;
  /** As `waiting`, for the story as it is now: read right before a scene is added. */
  waits: () => boolean;
};

function subscribe(listener: () => void): () => void {
  const stop = subscribeStoryList(listener);
  window.addEventListener(ROLEPLAY_LIBRARY_UPDATED_EVENT, listener);
  return () => {
    stop();
    window.removeEventListener(ROLEPLAY_LIBRARY_UPDATED_EVENT, listener);
  };
}

/**
 * Desk and phone Story: a Cast's first scene waits until it is known that the server has no story
 * of theirs (first-scene-check.ts). If it has one, Story shows it.
 */
export function useStoryFirstScene({
  mounted,
  activeSessionId,
  storyRef,
  sessionRef,
  story,
  updateToolSettings,
}: {
  mounted: boolean;
  activeSessionId: string | undefined;
  story: RoleplayStoryBeat[] | undefined;
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  sessionRef: MutableRefObject<string | undefined>;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
}): StoryFirstScene {
  const id = activeSessionId?.trim() || '';
  const needed = useSyncExternalStore(
    subscribe,
    () => mounted && firstSceneNeedsServer({ activeSessionId: id, story }),
    () => false
  );
  /** The story has scenes, and its autosave waits for the answer: what the server has comes first. */
  const held = useSyncExternalStore(
    subscribe,
    () => mounted && storyWaitsForServer({ activeSessionId: id, story }),
    () => false
  );
  const [answer, setAnswer] = useState<Answer | null>(null);
  const answerRef = useRef<Answer | null>(null);
  /** The question being asked. A new one ends the old. */
  const askedRef = useRef<Question | null>(null);

  const say = useCallback((next: Answer | null) => {
    answerRef.current = next;
    setAnswer(next);
  }, []);
  const forget = useCallback(() => {
    if (askedRef.current) stopTimers(askedRef.current);
    askedRef.current = null;
  }, []);

  const ask = useCallback(
    (forId: string, again: boolean) => {
      let asked = askedRef.current;
      if (!again || asked?.id !== forId) {
        forget();
        asked = { id: forId, out: 0, timers: [] };
        askedRef.current = asked;
      }
      const question = asked;
      const open = () => askedRef.current === question;
      const tell = (kind: Answer['kind']) => say({ id: forId, kind, at: Date.now() });
      stopTimers(question);
      question.timers.push(
        window.setTimeout(() => open() && tell('looking'), SAY_LOOKING_AFTER_MS),
        window.setTimeout(() => open() && tell('no-answer'), SAY_NO_ANSWER_AFTER_MS)
      );
      countRequest(question, 1);
      tell('asking');
      void askForSavedStory(forId, again).then(found => {
        countRequest(question, -1);
        // Another Cast was opened, or another request has answered.
        if (!open()) return;
        if (found === 'no-answer') {
          if (question.out > 0) return;
          stopTimers(question);
          tell('no-answer');
          return;
        }
        forget();
        const saved = noteServerStory(forId, found === 'none' ? null : found);
        const now = { activeSessionId: sessionRef.current, story: storyRef.current };
        if (saved && now.activeSessionId === forId && firstSceneNeedsServer(now)) {
          const draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
          sayDraftGone(draft, castOfStorySession(forId));
          const shown = storyDraftFromServer(saved);
          updateToolSettings(shown);
          // It is what Story opened now, not an edit.
          noteStoryOpened({ ...draft, ...shown });
          say(null);
          return;
        }
        tell('none');
      });
    },
    [forget, say, sessionRef, storyRef, updateToolSettings]
  );

  // Asked as Story opens on a Cast, not at the click. An answer is for the Cast asked about.
  useEffect(() => {
    if (!needed && !held) return;
    scheduleAfterCommit(() => {
      if (sessionRef.current === id && answerRef.current?.id !== id) ask(id, false);
    });
  }, [answer, ask, held, id, needed, sessionRef]);
  // Known now: scenes another browser added are shown, and the autosave that waited runs again.
  const heldRef = useRef('');
  useEffect(() => {
    const known = !held && heldRef.current === id && id;
    heldRef.current = held ? id : '';
    if (!known) return;
    const draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    const newer = newerSavedScenes({ ...draft, activeSessionId: id, story: storyRef.current });
    updateToolSettings(newer ? { activeSessionId: id, story: newer } : {});
  }, [held, id, storyRef, updateToolSettings]);
  useEffect(
    () => () => {
      forget();
      answerRef.current = null;
    },
    [forget, id]
  );

  // Asked again once a load ends or a backup replaced the list, and once the server is heard again.
  useEffect(() => {
    const listChanged = () =>
      scheduleAfterCommit(() => {
        const last = answerRef.current;
        if (last?.kind === 'none') say(null);
        else if (last?.kind === 'no-answer' && sessionRef.current === last.id) ask(last.id, true);
      });
    const serverHeard = () =>
      scheduleAfterCommit(() => {
        const last = answerRef.current;
        if (last?.kind !== 'no-answer' || (getSyncStatus().lastPullAt ?? 0) <= last.at) return;
        // One still running may just be slow: not a second download beside it.
        if (askedRef.current?.out) return;
        if (sessionRef.current === last.id) ask(last.id, true);
      });
    const stops = [subscribeStoryList(listChanged), subscribeSyncStatus(serverHeard)];
    return () => stops.forEach(stop => stop());
  }, [ask, say, sessionRef]);

  const waits = useCallback(() => {
    const known = answerRef.current;
    if (known?.kind === 'none' && known.id === sessionRef.current) return false;
    return firstSceneNeedsServer({ activeSessionId: sessionRef.current, story: storyRef.current });
  }, [sessionRef, storyRef]);
  const tryAgain = useCallback(() => {
    if (sessionRef.current) ask(sessionRef.current, true);
  }, [ask, sessionRef]);

  const known = answer?.id === id ? answer.kind : 'asking';
  const waiting = needed && known !== 'none';
  const line = !waiting
    ? null
    : known === 'looking'
      ? lookingForStory(id)
      : known === 'no-answer'
        ? `${storyNotChecked(id)} You can't write a first scene yet, so that a saved story isn't replaced.`
        : null;
  return {
    storyId: id,
    waiting,
    line,
    tryAgain: waiting && known === 'no-answer' ? tryAgain : null,
    waits,
  };
}
