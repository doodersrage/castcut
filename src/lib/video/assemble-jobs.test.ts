import assert from "node:assert/strict";
import { describe, it, mock, before, after } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const isServerFilmEncodeAvailable = mock.fn(async () => true);
const normalizeFilmCrossfadeSec = mock.fn((value: unknown) => (typeof value === "number" ? value : 0));
const normalizeFilmResolution = mock.fn((value: unknown) => (value === "1080p" ? "1080p" : "720p"));
type EncodeOptions = {
  resolution: string;
  crossfadeSec: number;
  audioBedUrl?: string;
  userId?: string | null;
  onProgress?: (ratio: number, label: string) => void;
};
let encodeImpl: (shots: unknown[], options: EncodeOptions, requestOrigin?: string) => Promise<unknown> =
  async () => ({ buffer: Buffer.from("fake-mp4-bytes"), mimeType: "video/mp4", extension: "mp4", width: 1080, height: 1920 });
const encodeFilmPlaylistServer = mock.fn(
  (shots: unknown[], options: EncodeOptions, requestOrigin?: string) => encodeImpl(shots, options, requestOrigin)
);
// The Gallery store is server-only (a Cut film kept on its Cast).
mock.module("server-only", { defaultExport: {}, namedExports: {} });
mock.module("./server-encode", {
  namedExports: {
    isServerFilmEncodeAvailable,
    normalizeFilmCrossfadeSec,
    normalizeFilmResolution,
    encodeFilmPlaylistServer,
    // No ffmpeg here: the finished file isn't read back (M4 F6).
    resolveFfmpegBinary: async () => null,
  },
});

let tmpDataDir = "";
let originalDataDirEnv: string | undefined;

async function waitUntil(
  predicate: () => boolean,
  { timeoutMs = 2000, intervalMs = 5 }: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("waitUntil: timed out");
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
}

describe("video-assemble-jobs", async () => {
  const { getFilmAssembleJob, readFilmAssembleOutput, startFilmAssembleJob } =
    await import("./assemble-jobs");

  before(async () => {
    tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "film-assemble-test-"));
    originalDataDirEnv = process.env.PROMPT_DATA_DIR;
    process.env.PROMPT_DATA_DIR = tmpDataDir;
  });

  after(async () => {
    if (originalDataDirEnv === undefined) {
      delete process.env.PROMPT_DATA_DIR;
    } else {
      process.env.PROMPT_DATA_DIR = originalDataDirEnv;
    }
    await fs.rm(tmpDataDir, { recursive: true, force: true });
  });

  describe("film-output is swept of films no job remembers (H4)", () => {
    it("removes old films only, never one a job holds, nothing else", async () => {
      const { sweepStaleFilmOutputs } = await import("./assemble-jobs");
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "film-output-sweep-"));
      try {
        const now = Date.now();
        const day = 24 * 60 * 60 * 1000;
        const write = async (name: string, age: number) => {
          const file = path.join(dir, name);
          await fs.writeFile(file, "x");
          const at = new Date(now - age);
          await fs.utimes(file, at, at);
        };
        await write("old-job.mp4", 2 * day);
        await write("held-job.mp4", 2 * day);
        await write("fresh-job.mp4", 60_000);
        await write("notes.txt", 2 * day);
        const removed = await sweepStaleFilmOutputs({ dir, now, held: new Set(["held-job.mp4"]) });
        assert.equal(removed, 1);
        assert.deepEqual((await fs.readdir(dir)).sort(), ["fresh-job.mp4", "held-job.mp4", "notes.txt"]);
        assert.equal(await sweepStaleFilmOutputs({ dir: path.join(dir, "missing") }), 0);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("the film can't be written (H1: disk full, no permission)", () => {
    it("errors with a reason a person can act on, and leaves no half file", async () => {
      // The data folder itself stays writable (the adult check record is read from its studio
      // database: unreadable, the film is refused before it is written — adult-held-server.ts);
      // the folder the film is written to is read-only.
      const readOnly = await fs.mkdtemp(path.join(os.tmpdir(), "film-assemble-ro-"));
      await fs.mkdir(path.join(readOnly, "film-output"));
      await fs.chmod(path.join(readOnly, "film-output"), 0o500);
      process.env.PROMPT_DATA_DIR = readOnly;
      try {
        const job = await startFilmAssembleJob({ shots: [{ url: "/a.png", title: "A", kind: "still" }] } as never);
        await waitUntil(() => getFilmAssembleJob(job.id)?.status === "error");
        const failed = getFilmAssembleJob(job.id)!;
        if (process.getuid?.() === 0) return; // root writes anywhere: nothing to check
        assert.match(failed.error ?? "", /can’t write to its data folder/);
        assert.match(failed.error ?? "", new RegExp(readOnly.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
        await assert.rejects(fs.access(path.join(readOnly, "film-output", `${job.id}.mp4`)));
      } finally {
        process.env.PROMPT_DATA_DIR = tmpDataDir;
        await fs.chmod(path.join(readOnly, "film-output"), 0o700);
        await fs.rm(readOnly, { recursive: true, force: true });
      }
    });

    it("its store can't be read at all: refused before anything starts, saying why", async () => {
      const unreadable = await fs.mkdtemp(path.join(os.tmpdir(), "film-assemble-nodb-"));
      await fs.chmod(unreadable, 0o500);
      process.env.PROMPT_DATA_DIR = unreadable;
      try {
        if (process.getuid?.() === 0) return; // root writes anywhere: nothing to check
        await assert.rejects(
          startFilmAssembleJob({ shots: [{ url: "/a.png", title: "A", kind: "still" }] } as never),
          /the adult check record could not be read/
        );
      } finally {
        process.env.PROMPT_DATA_DIR = tmpDataDir;
        await fs.chmod(unreadable, 0o700);
        await fs.rm(unreadable, { recursive: true, force: true });
      }
    });

    it("says so when the disk is full", async () => {
      const { filmWriteFailure } = await import("./assemble-jobs");
      const full = Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      assert.match(filmWriteFailure(full, "/data"), /disk is full/);
      assert.match(filmWriteFailure(new Error("odd"), "/data"), /couldn’t be saved on the server: odd/);
    });
  });

  describe("after a server restart (stage 1: jobs survive a restart)", () => {
    const restart = async () => {
      (globalThis as { __castcutFilmJobs?: Map<string, unknown> }).__castcutFilmJobs?.clear();
      const { restartServerJobsForTest } = await import("../sqlite/server-jobs");
      restartServerJobsForTest();
    };

    it("a finished film is still found and served from its file", async () => {
      const job = await startFilmAssembleJob({ shots: [{ url: "/a.png", title: "A", kind: "still" }] } as never);
      await waitUntil(() => getFilmAssembleJob(job.id)?.status === "completed");
      await restart();
      const after = getFilmAssembleJob(job.id);
      assert.equal(after?.status, "completed");
      assert.equal(after?.width, 1080);
      assert.equal(after?.hasStems, undefined);
      assert.equal(String(await readFilmAssembleOutput(job.id)), "fake-mp4-bytes");
    });

    it("one still encoding reads as stopped by the restart, with nothing to serve", async () => {
      const { SERVER_JOB_RESTARTED_ERROR } = await import("../sqlite/server-jobs");
      let finish = () => undefined as void;
      encodeImpl = () =>
        new Promise(resolve => {
          finish = () =>
            resolve({ buffer: Buffer.from("late"), mimeType: "video/mp4", extension: "mp4", width: 1, height: 1 });
        });
      try {
        const job = await startFilmAssembleJob({ shots: [{ url: "/a.png", title: "A", kind: "still" }] } as never);
        await waitUntil(() => getFilmAssembleJob(job.id)?.status === "running");
        await restart();
        const after = getFilmAssembleJob(job.id);
        assert.equal(after?.status, "error");
        assert.equal(after?.error, SERVER_JOB_RESTARTED_ERROR);
        assert.equal(await readFilmAssembleOutput(job.id), null);
      } finally {
        finish();
        encodeImpl = async () => ({ buffer: Buffer.from("fake-mp4-bytes"), mimeType: "video/mp4", extension: "mp4", width: 1080, height: 1920 });
      }
    });

    it("a forgotten film (moved to Cut's render queue) is not found again", async () => {
      const { forgetFilmAssembleJob } = await import("./assemble-jobs");
      const job = await startFilmAssembleJob({ shots: [{ url: "/a.png", title: "A", kind: "still" }] } as never);
      await waitUntil(() => getFilmAssembleJob(job.id)?.status === "completed");
      forgetFilmAssembleJob(job.id);
      await restart();
      assert.equal(getFilmAssembleJob(job.id), null);
    });
  });

  describe("a Cut film is kept on its Cast by the server, page open or not (stage 1)", () => {
    const shots = [{ url: "/a.png", title: "A", kind: "still" }];
    const keepAs = (entryId: string) => ({
      entryId,
      filename: "Mara-film.mp4",
      prompt: "Assembled film · Mara",
      tool: "cut",
      characterId: "cast-1",
      userTags: ["film"],
    });

    it("keeps the film and adds its entry before it reads finished", async () => {
      const { readNamespaceStorage } = await import("../sqlite/namespace-storage");
      const entryId = "11111111-2222-4333-8444-555555555555";
      const job = await startFilmAssembleJob({ shots, keepAs: keepAs(entryId) } as never);
      await waitUntil(() => getFilmAssembleJob(job.id)?.status === "completed");
      const done = getFilmAssembleJob(job.id)!;
      assert.equal(done.kept?.entryId, entryId);
      assert.match(done.kept?.originalPath ?? "", new RegExp(`^gallery-media/[^/]+/${entryId}/`));
      assert.equal(String(await fs.readFile(path.join(tmpDataDir, done.kept!.originalPath))), "fake-mp4-bytes");
      const gallery = readNamespaceStorage<Array<{ id: string; derivedKind?: string; characterId?: string; durableOriginalPath?: string }>>("comfy-gallery") ?? [];
      const entry = gallery.find(item => item.id === entryId);
      assert.equal(entry?.derivedKind, "film");
      assert.equal(entry?.characterId, "cast-1");
      assert.equal(entry?.durableOriginalPath, done.kept?.originalPath);
      // Said by the server, for a page closed mid-cut: "Your film is ready", linking to it.
      const { readServerNotices } = await import("../sqlite/server-notices");
      const notice = readServerNotices({ owner: null, sinceAt: 0 }).notices.find(item => item.key === `film:${job.id}`);
      assert.equal(notice?.title, "Your film is ready");
      assert.equal(notice?.href, `/gallery?focus=${entryId}`);
    });

    it("keeps the job that made it beside the film, without whose it is or the app's address (item 5)", async () => {
      const { readNamespaceStorage } = await import("../sqlite/namespace-storage");
      const { readFilmJobOfEntry } = await import("./film-job-server");
      const entryId = "22222222-2222-4333-8444-555555555555";
      const job = await startFilmAssembleJob({
        shots,
        resolution: "1080p",
        credits: ["Rae"],
        keepAs: { ...keepAs(entryId), cutRecipe: { version: 1, shots } },
        requestOrigin: "http://192.168.1.20:47832",
        userId: null,
      } as never);
      await waitUntil(() => getFilmAssembleJob(job.id)?.status === "completed");
      const done = getFilmAssembleJob(job.id)!;
      assert.match(done.kept?.cutJobPath ?? "", new RegExp(`^gallery-media/[^/]+/${entryId}/cut-job\\.json$`));
      const text = await fs.readFile(path.join(tmpDataDir, done.kept!.cutJobPath!), "utf8");
      assert.doesNotMatch(text, /192\.168|requestOrigin|userId|cutRecipe/);
      assert.equal(text.includes(tmpDataDir), false);
      const record = await readFilmJobOfEntry({ userId: null, entryId });
      assert.deepEqual(record?.job.shots, shots);
      assert.equal(record?.job.resolution, "1080p");
      assert.deepEqual(record?.job.credits, ["Rae"]);
      const gallery = readNamespaceStorage<Array<{ id: string; cutJobPath?: string }>>("comfy-gallery") ?? [];
      assert.equal(gallery.find(item => item.id === entryId)?.cutJobPath, done.kept?.cutJobPath);
      // Not in the job's record (it stays in memory only).
      assert.equal("input" in done, false);
    });

    it("a film kept before (no job file) reads as having none", async () => {
      const { readFilmJobOfEntry } = await import("./film-job-server");
      assert.equal(await readFilmJobOfEntry({ userId: null, entryId: "33333333-2222-4333-8444-555555555555" }), null);
    });

    it("a film kept from its encode by the page keeps its job too", async () => {
      const { keepFinishedFilm } = await import("./assemble-jobs");
      const { readFilmJobOfEntry } = await import("./film-job-server");
      const job = await startFilmAssembleJob({ shots, resolution: "720p" } as never);
      await waitUntil(() => getFilmAssembleJob(job.id)?.status === "completed");
      const entryId = "44444444-2222-4333-8444-555555555555";
      const kept = await keepFinishedFilm({ jobId: job.id, entryId, userId: null, viewer: { userId: null, all: true } });
      assert.equal(kept.ok, true);
      assert.match((kept as { cutJobPath?: string }).cutJobPath ?? "", /cut-job\.json$/);
      assert.deepEqual((await readFilmJobOfEntry({ userId: null, entryId }))?.job.shots, shots);
    });

    it("keeps nothing for a part, a master, or a film not asked to be kept", async () => {
      for (const extra of [
        { range: { startSec: 0, endSec: 1 } },
        { master: true },
        {},
      ]) {
        const entryId = "aaaaaaaa-2222-4333-8444-555555555555";
        const job = await startFilmAssembleJob({ shots, ...extra, ...("range" in extra || "master" in extra ? { keepAs: keepAs(entryId) } : {}) } as never);
        await waitUntil(() => getFilmAssembleJob(job.id)?.status === "completed");
        assert.equal(getFilmAssembleJob(job.id)?.kept, undefined, JSON.stringify(extra));
      }
    });
  });

  describe("getFilmAssembleJob / readFilmAssembleOutput for unknown ids", () => {
    it("returns null for a job id that doesn't exist", () => {
      assert.equal(getFilmAssembleJob("nope"), null);
    });

    it("returns null output for a job id that doesn't exist", async () => {
      assert.equal(await readFilmAssembleOutput("nope"), null);
    });
  });

  describe("startFilmAssembleJob validation", () => {
    it("throws when ffmpeg / server encode is unavailable", async () => {
      isServerFilmEncodeAvailable.mock.mockImplementationOnce(async () => false);
      await assert.rejects(
        startFilmAssembleJob({ shots: [{}] as never }),
        /ffmpeg is not available/
      );
    });

    it("throws when there are no shots", async () => {
      await assert.rejects(
        startFilmAssembleJob({ shots: [] }),
        /Include at least one shot in the cut/
      );
    });
  });

  describe("successful assemble job", () => {
    it("starts queued, transitions through running, and completes with the encoded output written to disk", async () => {
      let resolveEncode!: (value: {
        buffer: Buffer;
        mimeType: "video/mp4";
        extension: "mp4";
        width: number;
        height: number;
      }) => void;
      const deferred = new Promise<{
        buffer: Buffer;
        mimeType: "video/mp4";
        extension: "mp4";
        width: number;
        height: number;
      }>(resolve => {
        resolveEncode = resolve;
      });
      let capturedOnProgress: ((ratio: number, label: string) => void) | undefined;
      encodeImpl = async (_shots, options) => {
        capturedOnProgress = options.onProgress;
        return deferred;
      };

      const job = await startFilmAssembleJob({ shots: [{ id: "shot-1" }] as never });
      // runJob() is fire-and-forget but its synchronous prefix (setting status to "running")
      // runs immediately when called, before startFilmAssembleJob returns -- so by the time we
      // observe the job here it has typically already left "queued". Accept either as valid
      // rather than asserting a specific point in that race.
      assert.ok(job.status === "queued" || job.status === "running");

      await waitUntil(() => getFilmAssembleJob(job.id)?.status === "running");
      assert.equal(getFilmAssembleJob(job.id)?.label, "Starting encode…");

      capturedOnProgress?.(0.5, "Encoding frames…");
      await waitUntil(() => getFilmAssembleJob(job.id)?.ratio === 0.5);
      assert.equal(getFilmAssembleJob(job.id)?.label, "Encoding frames…");
      assert.equal(getFilmAssembleJob(job.id)?.status, "running");

      resolveEncode({
        buffer: Buffer.from("finished-mp4-bytes"),
        mimeType: "video/mp4",
        extension: "mp4",
        width: 640,
        height: 480,
      });

      await waitUntil(() => getFilmAssembleJob(job.id)?.status === "completed");
      const finished = getFilmAssembleJob(job.id)!;
      assert.equal(finished.ratio, 1);
      assert.equal(finished.label, "Encode complete");
      assert.equal(finished.mimeType, "video/mp4");
      assert.equal(finished.extension, "mp4");
      assert.equal(finished.byteLength, Buffer.byteLength("finished-mp4-bytes"));
      assert.equal(finished.width, 640);
      assert.equal(finished.height, 480);
      assert.ok(finished.outputRelativePath?.includes("film-output"));
      assert.equal("buffer" in finished, false); // internal buffer must not leak on the public job

      const output = await readFilmAssembleOutput(job.id);
      assert.equal(output?.toString("utf8"), "finished-mp4-bytes");

      const onDisk = await fs.readFile(path.join(tmpDataDir, finished.outputRelativePath!));
      assert.equal(onDisk.toString("utf8"), "finished-mp4-bytes");
    });
  });

  describe("what the sound-only raise did (sound-line-raise.ts)", () => {
    it("is on the job's live answer, and never reaches the journal", async () => {
      encodeImpl = async () => ({
        buffer: Buffer.from("film-with-a-sigh"),
        mimeType: "video/mp4",
        extension: "mp4",
        width: 640,
        height: 360,
        soundLineNote: "raised 1 sound-only line to sit just under the spoken lines (−13.9 LUFS)",
      });
      const job = await startFilmAssembleJob({ shots: [{ id: "shot-1" }] as never });
      await waitUntil(() => getFilmAssembleJob(job.id)?.status === "completed");
      assert.match(getFilmAssembleJob(job.id)?.soundLineNote ?? "", /raised 1 sound-only line/);
      const { readJournaledServerJob } = await import("../sqlite/server-jobs");
      const journaled = readJournaledServerJob<{ status: string; soundLineNote?: string }>("film", job.id);
      assert.equal(journaled?.status, "completed");
      assert.equal("soundLineNote" in (journaled ?? {}), false);
    });
  });

  // #177: the folder was read when the film was written, after the encode, so a folder change
  // mid-encode sent the film (and its "can't write" reason) to the new folder.
  describe("the data folder is the one the job started with (#177)", () => {
    it("writes the film there, though PROMPT_DATA_DIR changes while it encodes", async () => {
      let resolveEncode!: (value: unknown) => void;
      const deferred = new Promise(resolve => {
        resolveEncode = resolve;
      });
      encodeImpl = async () => deferred;
      const otherDir = await fs.mkdtemp(path.join(os.tmpdir(), "film-assemble-other-"));
      try {
        const job = await startFilmAssembleJob({ shots: [{ id: "shot-1" }] as never });
        await waitUntil(() => getFilmAssembleJob(job.id)?.status === "running");
        process.env.PROMPT_DATA_DIR = otherDir;
        resolveEncode({
          buffer: Buffer.from("started-here"),
          mimeType: "video/mp4",
          extension: "mp4",
          width: 640,
          height: 480,
        });
        await waitUntil(() => getFilmAssembleJob(job.id)?.status === "completed");
        const finished = getFilmAssembleJob(job.id)!;
        assert.equal("dataDir" in finished, false); // the folder is never in the job's answer
        const onDisk = await fs.readFile(path.join(tmpDataDir, finished.outputRelativePath!));
        assert.equal(onDisk.toString("utf8"), "started-here");
        await assert.rejects(fs.access(path.join(otherDir, finished.outputRelativePath!)));
      } finally {
        process.env.PROMPT_DATA_DIR = tmpDataDir;
        await fs.rm(otherDir, { recursive: true, force: true });
      }
    });
  });

  describe("failed assemble job", () => {
    it("marks the job as error with the failure message, and readFilmAssembleOutput returns null", async () => {
      encodeImpl = async () => {
        throw new Error("ffmpeg exploded");
      };

      const job = await startFilmAssembleJob({ shots: [{ id: "shot-2" }] as never });
      await waitUntil(() => getFilmAssembleJob(job.id)?.status === "error");

      const finished = getFilmAssembleJob(job.id)!;
      assert.equal(finished.status, "error");
      assert.equal(finished.error, "ffmpeg exploded");
      assert.equal(finished.label, "Encode failed");
      assert.equal(await readFilmAssembleOutput(job.id), null);
    });
  });
});
