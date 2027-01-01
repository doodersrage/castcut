'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { isCloudEngine } from '@/lib/engine/capabilities';
import { isQwenImage21Model } from '@/lib/engine/qwen-image-21-renderer';
import { sharedLlmRequestBody } from '@/lib/llm/request-options';
import type { FigureSlot } from '@/lib/prompt/compose-figure-slot';
import type { ComposeMode } from '@/lib/prompt/compose-prompt';
import {
  scanComposeTransferWithVision,
  type ComposePicturesRead,
} from '@/lib/prompt/compose-transfer-scan-client';
import type { ComposeTransferRecipe } from '@/lib/prompt/compose-transfer-scan-shared';
import type { SharedToolSettings } from '@/lib/settings/cache';

/** What the page says about the last reading. */
export type ComposeNamesNote =
  | { state: 'reading' }
  /** The instruction as it was queued, with the names in it. */
  | { state: 'named'; text: string; message?: string }
  /** Something to know: it was queued as written and why, or a picture the scan left out. */
  | { state: 'said'; message: string };

const SAY_IT =
  'To name it yourself, write what goes and what comes, such as “Replace the red sweater with the green jacket from Image 2”.';

const pictures = (images: number[]) =>
  images.map(image => `Image ${image}`).join(images.length === 2 ? ' and ' : ', ');

/**
 * Compose's transfer names (issue: two pictures, and Image 1 came back unchanged). Qwen-Image 2.1
 * only swaps what the instruction names, so before a transfer is queued the pictures are read and
 * their names added to the person's words. Kept in memory: each picture is read once.
 */
export function useComposePictureNames(input: {
  slots: FigureSlot[];
  mode: ComposeMode;
  setMode: (mode: ComposeMode) => void;
  recipe: ComposeTransferRecipe;
  shared: SharedToolSettings;
  instruction: string;
  setInstruction: (value: string) => void;
  output: string;
  setOutput: (value: string) => void;
  setError: (value: string | null) => void;
  setScanning: (value: boolean) => void;
}) {
  const { slots, mode, setMode, recipe, shared, instruction, setInstruction } = input;
  const { output, setOutput, setError, setScanning } = input;
  const [namesNote, setNamesNote] = useState<ComposeNamesNote | null>(null);
  const [replacedWords, setReplacedWords] = useState<string | null>(null);
  const readRef = useRef<ComposePicturesRead>(new Map());
  /** Instructions that already have the names of these pictures. */
  const namedRef = useRef<Array<{ pictures: string; text: string; from: string }>>([]);
  /** The last scan: its text, the words of the person's own it ends with, and what it was made for. */
  const scanRef = useRef<{
    text: string;
    extra: string;
    pictures: string;
    recipe: ComposeTransferRecipe;
  } | null>(null);
  const readingRef = useRef(false);
  const outputRef = useRef(output);
  useEffect(() => {
    outputRef.current = output;
  }, [output]);

  const filled = slots
    .map((slot, index) => ({ index: index + 1, file: slot.file, previewUrl: slot.previewUrl }))
    .filter(slot => slot.file || slot.previewUrl);
  const picturesKey = filled.map(slot => `${slot.index} ${slot.previewUrl}`).join('\n');
  const picturesRef = useRef(picturesKey);
  useEffect(() => {
    picturesRef.current = picturesKey;
  }, [picturesKey]);
  const namesPictures =
    mode === 'transfer' &&
    filled.length >= 2 &&
    isQwenImage21Model(shared.model) &&
    !isCloudEngine(shared.inferenceEngine);

  const remember = (text: string, from = text) => {
    namedRef.current = [...namedRef.current.slice(-20), { pictures: picturesKey, text, from }];
  };

  // Another picture in a slot: the names of the one before it go, the person's words stay.
  useEffect(() => {
    const entries = namedRef.current.filter(entry => entry.text === outputRef.current);
    const stale = entries.find(
      entry => entry.pictures !== picturesKey && entry.from !== entry.text
    );
    if (!stale || entries.some(entry => entry.pictures === picturesKey)) return;
    scheduleAfterCommit(() => setOutput(stale.from));
  }, [picturesKey, setOutput]);

  const scanTransferWithVision = async () => {
    if (filled.length < 2) {
      setError('Add Image 1 and at least one donor (Image 2–4) for a transfer scan.');
      return;
    }
    if (readingRef.current) return;
    readingRef.current = true;
    setScanning(true);
    setError(null);
    setNamesNote(null);
    try {
      if (mode !== 'transfer') {
        setMode('transfer');
      }
      // Words that name no picture ("at sunset") follow the new instruction. An instruction that
      // names pictures is what the scan writes anew; the page offers the old one back.
      const own = instruction.trim();
      const lastScan = scanRef.current;
      const scanned = lastScan?.text === own;
      const extra = scanned ? lastScan.extra : /\bimage\s*[1-4]\b/i.test(own) ? '' : own;
      const { prompt, unnamed } = await scanComposeTransferWithVision({
        slots: filled,
        recipe,
        extraHints: extra || undefined,
        read: readRef.current,
        shared,
      });
      scanRef.current = { text: prompt, extra, pictures: picturesKey, recipe };
      remember(prompt);
      setReplacedWords(own && !extra && !scanned ? instruction : null);
      setInstruction(prompt);
      if (unnamed.length) {
        setNamesNote({
          state: 'said',
          message: `The scan’s instruction doesn’t use ${pictures(unnamed)}. To use ${unnamed.length > 1 ? 'them' : 'it'}, add in the prompt box what should come from ${unnamed.length > 1 ? 'each' : 'it'}.`,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transfer scan failed.');
    } finally {
      readingRef.current = false;
      setScanning(false);
    }
  };

  const putWordsBack = useCallback(() => {
    if (replacedWords === null) return;
    setInstruction(replacedWords);
    setReplacedWords(null);
  }, [replacedWords, setInstruction]);

  /**
   * The text to queue: `text` with the pictures' names in it. Null while a reading is running (the
   * press that started it queues). A reading that fails never stops the queue; the page says so.
   */
  const nameForQueue = async (text: string): Promise<string | null> => {
    if (readingRef.current) return null;
    if (!namesPictures || !text.trim()) {
      setNamesNote(null);
      return text;
    }
    // Compose puts its own lead-in first; words added after the names are looked at again.
    const named = namedRef.current.some(
      entry => entry.pictures === picturesKey && text.trim().endsWith(entry.text)
    );
    if (named) return text;
    const unread = filled.some(slot => !readRef.current.has(slot.previewUrl ?? ''));
    if (unread && sharedLlmRequestBody(shared).llmProvider) {
      setNamesNote({
        state: 'said',
        message: `Your instruction was queued as you wrote it. Reading the pictures would send them to the online language model you picked, so that only happens when you press “Scan all images → instruction”. ${SAY_IT}`,
      });
      return text;
    }
    readingRef.current = true;
    setNamesNote({ state: 'reading' });
    try {
      // The scan's own instruction, for pictures that were changed since: written anew for these.
      const scan = scanRef.current;
      const rescan =
        scan && scan.pictures !== picturesKey && text.trim().endsWith(scan.text) ? scan : null;
      const answer = await scanComposeTransferWithVision({
        slots: filled,
        recipe: rescan?.recipe ?? recipe,
        ...(rescan ? { extraHints: rescan.extra || undefined } : { instruction: text }),
        read: readRef.current,
        shared,
      });
      const unnamed = answer.unnamed;
      const prompt = rescan
        ? `${text.trim().slice(0, -rescan.text.length)}${answer.prompt}`
        : answer.prompt;
      // Words typed, or a picture changed, while these were read: the box stays as it is. What was
      // pressed is what is queued.
      const unchanged = outputRef.current === text && picturesRef.current === picturesKey;
      if (rescan && unchanged) {
        scanRef.current = { ...rescan, text: answer.prompt, pictures: picturesKey };
        setInstruction(answer.prompt);
      }
      const message = unnamed.length
        ? `Castcut couldn’t tell what should come from ${pictures(unnamed)}. ${SAY_IT}`
        : undefined;
      if (prompt === text.trim()) {
        setNamesNote(
          message
            ? {
                state: 'said',
                message: `Your instruction was queued as you wrote it. ${message}`,
              }
            : null
        );
      } else {
        setNamesNote({ state: 'named', text: prompt, message });
      }
      if (!unnamed.length) remember(prompt, rescan ? prompt : text);
      if (unchanged) setOutput(prompt);
      return prompt;
    } catch (err) {
      const reason = (err instanceof Error ? err.message : 'no answer').trim().replace(/\.?$/, '.');
      setNamesNote({
        state: 'said',
        message: `Castcut couldn’t read the pictures, so your instruction was queued as you wrote it and the result may look like Image 1. Reason: ${reason} Check the vision model under Settings → LLM and queue again. ${SAY_IT}`,
      });
      return text;
    } finally {
      readingRef.current = false;
    }
  };

  return {
    namesNote,
    namesPictures,
    nameForQueue,
    scanTransferWithVision,
    replacedWords,
    putWordsBack,
  };
}
