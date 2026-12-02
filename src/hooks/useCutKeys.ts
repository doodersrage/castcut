'use client';

import { useEffect } from 'react';
import { CUT_TIMELINE_ZOOM_EVENT } from '@/components/cut/CutTimeline';
import type { useCutPreview } from '@/hooks/useCutPreview';
import type { CutAudition } from '@/hooks/useCutAudition';
import type { CutSelection } from '@/hooks/useCutSelection';
import type { CutTransport } from '@/hooks/useCutTransport';
import type { useCutRoom } from '@/hooks/useCutRoom';
import { addCutMarker } from '@/lib/film/cut-markers';
import { moveCutShot, withCutShotEdit } from '@/lib/film/cut-plan';
import { STILL_MOTION_FPS } from '@/lib/video/polish';

/** The Cut's keys, for its shortcuts list (handled in the room and its timeline). */
export const CUT_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['Space', 'pause / play'],
  ['J · K · L', 'reverse · stop · forward (again: 2×, 4×)'],
  ['← →', 'previous / next shot'],
  [', .', 'one frame back / on'],
  ['Shift + ← →', 'a second back / on'],
  ['Home / End', 'start / end'],
  ['Alt + ← →', 'move the shot'],
  ['S', 'split at the playhead'],
  ['I / O', 'trim in / out'],
  ['F', 'freeze frame'],
  ['D', 'duplicate'],
  ['T / Shift + T', 'try the next / earlier take'],
  ['Enter · Esc', 'keep the take · back to the one it had'],
  ['Delete', 'leave it out / back in'],
  ['M', 'marker'],
  ['[ ]', 'previous / next marker'],
  ['+ − \\', 'zoom'],
  ['Shift-click', 'pick several'],
  ['Alt while dragging an edge', 'no snapping'],
  ['Ctrl + Z', 'undo'],
];

/**
 * The Cut room's keys: Space play / pause, ← → shots, Alt+← → move the shot, Delete leave it out /
 * back in, Ctrl+Z / Ctrl+Shift+Z undo / redo, S split, I / O trim in / out at the playhead,
 * J / K / L shuttle (reverse / stop / forward; again: 2×, then 4×), , . one frame, F freeze, D duplicate, M marker, [ ] the
 * marker before / after, + − \ zoom. Not while typing in a field.
 */
export function useCutKeys(input: {
  vm: Pick<
    ReturnType<typeof useCutRoom>,
    'undo' | 'redo' | 'setOptions' | 'options' | 'split' | 'duplicate' | 'freezeFrame'
  >;
  preview: ReturnType<typeof useCutPreview>;
  transport: CutTransport;
  selection: CutSelection;
  audition: CutAudition;
  /** Your markers and the review comments' moments, in film order. */
  markTimes: number[];
  /** The shot list keys in their shown order. */
  order: string[];
}) {
  const { undo, redo, setOptions, options, split, duplicate, freezeFrame } = input.vm;
  const { preview, markTimes, order } = input;
  const { activeKey, clipPoint, splitAt, step } = input.transport;
  const { selected, clear: clearSelection, leaveOut } = input.selection;
  const { audition } = input;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if (event.key === ' ' && !(target instanceof HTMLButtonElement)) {
        event.preventDefault();
        if (preview.playing) preview.pause();
        else preview.play();
        return;
      }
      // Shift+← →: a second; Home / End: the start and the end.
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && event.shiftKey && !mod) {
        event.preventDefault();
        preview.seek(preview.time + (event.key === 'ArrowLeft' ? -1 : 1));
        return;
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        preview.seek(event.key === 'Home' ? 0 : preview.total);
        return;
      }
      // An audition: Escape goes back to the take it had, Enter keeps the one on trial.
      if (event.key === 'Escape' && audition.key) {
        event.preventDefault();
        audition.cancel();
        return;
      }
      if (
        event.key === 'Enter' &&
        audition.key &&
        !mod &&
        !(target instanceof HTMLButtonElement) &&
        !(target instanceof HTMLAnchorElement)
      ) {
        event.preventDefault();
        void audition.keep();
        return;
      }
      if (event.key === 'Escape' && selected.length) {
        clearSelection();
        return;
      }
      // [ ]: the marker (or review comment) before / after the playhead.
      if ((event.key === '[' || event.key === ']') && !mod) {
        event.preventDefault();
        const next =
          event.key === '['
            ? [...markTimes].reverse().find(t => t < preview.time - 0.05)
            : markTimes.find(t => t > preview.time + 0.05);
        if (next !== undefined) preview.seek(next);
        return;
      }
      // + − zoom the timeline, \ fits the cut to it.
      if (
        (event.key === '+' || event.key === '=' || event.key === '-' || event.key === '\\') &&
        !mod
      ) {
        event.preventDefault();
        window.dispatchEvent(
          new CustomEvent(CUT_TIMELINE_ZOOM_EVENT, {
            detail: event.key === '-' ? 'out' : event.key === '\\' ? 'fit' : 'in',
          })
        );
        return;
      }
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !mod) {
        event.preventDefault();
        const delta = event.key === 'ArrowLeft' ? -1 : 1;
        if (event.altKey && activeKey) {
          setOptions({
            ...options,
            shotEdits: { ...options.shotEdits, order: moveCutShot(order, activeKey, delta) },
          });
        } else {
          step(delta);
        }
        return;
      }
      if (!mod && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === 'm') {
          event.preventDefault();
          setOptions({
            ...options,
            markers: addCutMarker(options.markers, preview.time, crypto.randomUUID().slice(0, 8)),
          });
          return;
        }
        if (key === 's' && splitAt) {
          event.preventDefault();
          split(splitAt.key, splitAt.fileSec);
          return;
        }
        if ((key === 'i' || key === 'o') && clipPoint) {
          event.preventDefault();
          setOptions({
            ...options,
            shotEdits: withCutShotEdit(
              options.shotEdits,
              order,
              clipPoint.key,
              key === 'i'
                ? { trimStartSec: clipPoint.fileSec > 0.05 ? clipPoint.fileSec : undefined }
                : { trimEndSec: clipPoint.fileSec }
            ),
          });
          return;
        }
        if (key === 'k') {
          event.preventDefault();
          preview.pause();
          return;
        }
        // L / J: shuttle forward / in reverse, faster on each press (cut-shuttle.ts).
        if (key === 'l' || key === 'j') {
          event.preventDefault();
          preview.shuttleBy(key === 'l' ? 1 : -1);
          return;
        }
        if (key === ',' || key === '.') {
          event.preventDefault();
          preview.pause();
          preview.seek(Math.max(0, preview.time + (key === ',' ? -1 : 1) / STILL_MOTION_FPS));
          return;
        }
        if (key === 'f' && clipPoint) {
          event.preventDefault();
          void freezeFrame(clipPoint.key, clipPoint.fileSec);
          return;
        }
        // T / Shift+T: the shot's next / earlier take, on trial in place.
        if (key === 't' && (audition.key ?? activeKey)) {
          event.preventDefault();
          audition.step(audition.key ?? activeKey!, event.shiftKey ? -1 : 1, {
            loop: preview.loop,
            playing: preview.playing,
          });
          return;
        }
        if (key === 'd' && activeKey) {
          event.preventDefault();
          duplicate(activeKey);
          return;
        }
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selected.length > 1) {
        event.preventDefault();
        leaveOut();
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && activeKey) {
        event.preventDefault();
        const included = options.shotEdits?.shots?.[activeKey]?.include !== false;
        setOptions({
          ...options,
          shotEdits: withCutShotEdit(options.shotEdits, order, activeKey, { include: !included }),
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    markTimes,
    selected,
    audition,
    clearSelection,
    leaveOut,
    activeKey,
    clipPoint,
    duplicate,
    freezeFrame,
    options,
    order,
    preview,
    redo,
    setOptions,
    split,
    splitAt,
    step,
    undo,
  ]);
}
