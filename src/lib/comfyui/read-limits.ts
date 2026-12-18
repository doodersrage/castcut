/**
 * How long a ComfyUI `/queue` or `/system_stats` read waits (#294).
 *
 * A ComfyUI busy scanning its assets or loading a model took 6 s to answer `/queue` (2026-12-12):
 * a 5 s limit read that as no answer, and some callers read no answer as an empty queue or a
 * gone job.
 *
 * - Run paths — Scene runs, server takes, the render queue, and anything that decides whether to
 *   queue, wait, cancel or restart — wait {@link COMFY_RUN_READ_MS}: an answer matters more there
 *   than a fast one.
 * - Health and status checks (the header status, Settings health, warm-up probes) keep their short
 *   limits: they are asked often, and a slow answer is itself what they report.
 *
 * Either way a read that times out means "couldn't check" — never an empty queue, a missing node
 * or a ComfyUI that is down.
 */
export const COMFY_RUN_READ_MS = 15_000;
