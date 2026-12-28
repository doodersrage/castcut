import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { localDateStamp } from '../app/local-date';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery';
import type { RoleplayStoryBeat } from './roleplay';

const buildZipBlob = mock.fn((files: Array<{ filename: string; data: Uint8Array }>) => {
  const total = files.reduce((sum, f) => sum + f.data.length, 0);
  return new Blob([`zip:${files.length}:${total}`], { type: 'application/zip' });
});
mock.module('../gallery/zip-core', { namedExports: { buildZipBlob } });

let galleryEntries: ComfyGalleryEntry[] = [];
const loadComfyGallery = mock.fn(() => galleryEntries);
const galleryEntryLightboxUrls = mock.fn((_entry: ComfyGalleryEntry) => [] as string[]);
const galleryEntryPrimaryViewUrl = mock.fn((_entry: ComfyGalleryEntry) => null as string | null);
mock.module('../gallery/comfyui-gallery', {
  namedExports: { loadComfyGallery, galleryEntryLightboxUrls, galleryEntryPrimaryViewUrl },
});

const formatRoleplayStoryMarkdown = mock.fn((_input: unknown) => '# Story markdown');
const lastCompletedRoleplayStillUrl = mock.fn((_beat: RoleplayStoryBeat) => null as string | null);
const roleplayBeatPromptIds = mock.fn((_beat: RoleplayStoryBeat) => [] as string[]);
const roleplayStillBasename = mock.fn((title: string, index: number) => `${index}-${title}`);
const slugRoleplayExportPart = mock.fn((value: string, _fallback: string) => value.toLowerCase());
mock.module('./roleplay', {
  namedExports: {
    formatRoleplayStoryMarkdown,
    lastCompletedRoleplayStillUrl,
    roleplayBeatPromptIds,
    roleplayStillBasename,
    slugRoleplayExportPart,
  },
});

type FetchImpl = (url: string) => Response | Promise<Response>;
/** The server's answer to the page's ask (/api/adult-check/held), for each address asked. */
type HeldReply = (urls: string[]) => Response;
const clear: HeldReply = () => Response.json({ held: [] });
function installFetchStub(impl: FetchImpl, heldReply: HeldReply = clear) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  const asks: string[][] = [];
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    if (url === '/api/adult-check/held') {
      const urls = (JSON.parse(String(init?.body ?? '{}')) as { urls: string[] }).urls;
      asks.push(urls);
      return Promise.resolve(heldReply(urls));
    }
    calls.push(url);
    return Promise.resolve(impl(url));
  }) as typeof fetch;
  return {
    calls,
    asks,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

/** An app address the server can answer for (a ComfyUI file). */
const at = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;

function binaryResponse(bytes: string, contentType: string | null, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 404,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    arrayBuffer: async () => new TextEncoder().encode(bytes).buffer,
    blob: async () => new Blob([bytes], { type: contentType ?? 'application/octet-stream' }),
  } as unknown as Response;
}

function installDom(): { hrefs: string[]; downloads: string[]; clicks: number } {
  const hrefs: string[] = [];
  const downloads: string[] = [];
  let clicks = 0;
  const RealURL = URL;
  Object.defineProperty(globalThis, 'URL', {
    configurable: true,
    value: Object.assign(RealURL, {
      createObjectURL: mock.fn(() => 'blob:mock-url'),
      revokeObjectURL: mock.fn((_url: string) => {}),
    }),
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: (tag: string) => {
        assert.equal(tag, 'a');
        return {
          set href(value: string) {
            hrefs.push(value);
          },
          set download(value: string) {
            downloads.push(value);
          },
          click: () => {
            clicks += 1;
          },
        };
      },
    },
  });
  return { hrefs, downloads, get clicks() {
    return clicks;
  } };
}

function beat(overrides: Partial<RoleplayStoryBeat> = {}): RoleplayStoryBeat {
  return {
    id: 'beat-1',
    title: 'Opening Scene',
    blurb: 'x',
    at: 0,
    ...overrides,
  };
}

function resetMocks() {
  galleryEntries = [];
  for (const m of [
    buildZipBlob,
    loadComfyGallery,
    galleryEntryLightboxUrls,
    galleryEntryPrimaryViewUrl,
    formatRoleplayStoryMarkdown,
    lastCompletedRoleplayStillUrl,
    roleplayBeatPromptIds,
    roleplayStillBasename,
    slugRoleplayExportPart,
  ]) {
    m.mock.resetCalls();
  }
  galleryEntryLightboxUrls.mock.mockImplementation(() => []);
  galleryEntryPrimaryViewUrl.mock.mockImplementation(() => null);
  lastCompletedRoleplayStillUrl.mock.mockImplementation(() => null);
  roleplayBeatPromptIds.mock.mockImplementation(() => []);
  delete (globalThis as { document?: unknown }).document;
}

afterEach(resetMocks);

describe('roleplay-export', async () => {
  const { downloadRoleplayUrl, downloadRoleplayStoryBundle } = await import('./roleplay-export');

  describe('downloadRoleplayUrl', () => {
    it('fetches the url and triggers a download of the resulting blob', async () => {
      const { hrefs, downloads } = installDom();
      const stub = installFetchStub(() => binaryResponse('data', 'image/png'));
      try {
        await downloadRoleplayUrl(at('x.png'), 'output.png');
        assert.equal(stub.calls.length, 1);
        assert.deepEqual(stub.asks, [[at('x.png')]], 'asked before it was fetched');
        assert.deepEqual(hrefs, ['blob:mock-url']);
        assert.deepEqual(downloads, ['output.png']);
      } finally {
        stub.restore();
      }
    });

    it('throws when the fetch response is not ok', async () => {
      installDom();
      const stub = installFetchStub(() => binaryResponse('', null, false));
      try {
        await assert.rejects(
          () => downloadRoleplayUrl(at('missing.png'), 'x.png'),
          /Download failed \(HTTP 404\)/
        );
      } finally {
        stub.restore();
      }
    });
  });

  describe('downloadRoleplayStoryBundle', () => {
    it('builds a zip with story.md plus a still per beat (from gallery lookup), triggers download, and reports counts', async () => {
      installDom();
      galleryEntries = [{ id: 'g1', promptId: 'prompt-1' } as ComfyGalleryEntry];
      galleryEntryLightboxUrls.mock.mockImplementation(() => [at('still.jpg')]);
      const stub = installFetchStub(() => binaryResponse('image-bytes', 'image/jpeg'));
      try {
        const result = await downloadRoleplayStoryBundle({
          story: [beat({ promptId: 'prompt-1' })],
        });
        assert.equal(result.files, 2); // story.md + 1 still
        assert.equal(result.stills, 1);
        assert.equal(result.clips, 0);
        assert.equal(buildZipBlob.mock.calls.length, 1);
        const files = buildZipBlob.mock.calls[0]!.arguments[0] as Array<{ filename: string }>;
        assert.equal(files[0]!.filename, 'story.md');
        assert.ok(files[1]!.filename.startsWith('stills/'));
        assert.ok(files[1]!.filename.endsWith('.jpg'));
      } finally {
        stub.restore();
      }
    });

    it('counts a beat with no resolvable still/clip url as null without fetching', async () => {
      installDom();
      const stub = installFetchStub(() => binaryResponse('x', 'image/png'));
      try {
        const result = await downloadRoleplayStoryBundle({ story: [beat()] });
        assert.equal(result.stills, 0);
        assert.equal(result.clips, 0);
        assert.equal(stub.calls.length, 0);
      } finally {
        stub.restore();
      }
    });

    it('falls back to a completed still imageUrl when no gallery entry matches', async () => {
      installDom();
      const stub = installFetchStub(() => binaryResponse('x', 'image/png'));
      try {
        const result = await downloadRoleplayStoryBundle({
          story: [beat({ stillStatus: 'completed', imageUrl: at('still2.png') })],
        });
        assert.equal(result.stills, 1);
      } finally {
        stub.restore();
      }
    });

    it('counts a still fetch failure (non-ok or thrown) as null without throwing', async () => {
      installDom();
      const stub = installFetchStub(() => binaryResponse('', null, false));
      try {
        const result = await downloadRoleplayStoryBundle({
          story: [beat({ stillStatus: 'completed', imageUrl: at('x.png') })],
        });
        assert.equal(result.stills, 0);
      } finally {
        stub.restore();
      }
    });

    it('falls back to a matching gallery entry for a non-completed clip with a clipPromptId', async () => {
      installDom();
      galleryEntries = [{ id: 'g1', promptId: 'clip-prompt-1' } as ComfyGalleryEntry];
      galleryEntryLightboxUrls.mock.mockImplementation(() => []);
      galleryEntryPrimaryViewUrl.mock.mockImplementation(() => at('from-gallery.mp4'));
      const stub = installFetchStub(() => binaryResponse('clip-bytes', 'video/mp4'));
      try {
        const result = await downloadRoleplayStoryBundle({
          story: [beat({ clipPromptId: 'clip-prompt-1' })],
        });
        assert.equal(result.clips, 1);
      } finally {
        stub.restore();
      }
    });

    it('counts a clip fetch failure (non-ok) as null without throwing', async () => {
      installDom();
      const stub = installFetchStub(() => binaryResponse('', null, false));
      try {
        const result = await downloadRoleplayStoryBundle({
          story: [beat({ clipStatus: 'completed', clipUrl: at('clip.mp4') })],
        });
        assert.equal(result.clips, 0);
      } finally {
        stub.restore();
      }
    });

    it('includes a completed clip and counts it', async () => {
      installDom();
      const stub = installFetchStub(() => binaryResponse('clip-bytes', 'video/mp4'));
      try {
        const result = await downloadRoleplayStoryBundle({
          story: [beat({ clipStatus: 'completed', clipUrl: at('clip.mp4') })],
        });
        assert.equal(result.clips, 1);
        const files = buildZipBlob.mock.calls[0]!.arguments[0] as Array<{ filename: string }>;
        assert.ok(files.some(f => f.filename.startsWith('clips/') && f.filename.endsWith('.mp4')));
      } finally {
        stub.restore();
      }
    });

    it('leaves out a film made in the page (no address to ask about), and says so', async () => {
      installDom();
      const result = await downloadRoleplayStoryBundle({
        story: [],
        film: { filename: 'movie.mp4', data: new Uint8Array([1, 2, 3]) },
      });
      const files = buildZipBlob.mock.calls[0]!.arguments[0] as Array<{ filename: string }>;
      assert.deepEqual(
        files.map(file => file.filename),
        ['story.md', 'left-out.txt']
      );
      assert.equal(result.adultHeldLeftOut, 1);
      assert.match(result.message, /^1 item left out — it was made in the page or comes from outside the app, so the picture check can't clear it\.$/);
      const markdownArg = formatRoleplayStoryMarkdown.mock.calls[0]!.arguments[0] as {
        filmFilename: string | null;
      };
      assert.equal(markdownArg.filmFilename, null);
    });

    it('omits the film file when film.data is empty', async () => {
      installDom();
      const result = await downloadRoleplayStoryBundle({
        story: [],
        film: { filename: 'movie.mp4', data: new Uint8Array([]) },
      });
      assert.equal(result.files, 1); // story.md only
    });

    it("builds the zip filename from the bio name (slugified) and today's date", async () => {
      slugRoleplayExportPart.mock.mockImplementation((value: string) =>
        value.toLowerCase().replace(/\s+/g, '-')
      );
      const { downloads } = installDom();
      await downloadRoleplayStoryBundle({
        story: [],
        bio: { name: 'Captain Nib', look: 'x', personality: 'y' },
      });
      const today = localDateStamp();
      assert.equal(downloads[0], `roleplay-captain-nib-${today}.zip`);
    });
  });
});

describe('Story files ask the server before they pack a still or clip', async () => {
  const { downloadRoleplayUrl, downloadRoleplayStoryBundle } = await import('./roleplay-export');
  const { PICTURE_CHECK_NOT_READY_NOTE, UNTRACED_WAITING_WHY } = await import('../adult/untraced-waiting');

  it('a still the server holds is left out, and the ZIP says how many and why; a clear one goes', async () => {
    installDom();
    const stub = installFetchStub(
      () => binaryResponse('bytes', 'image/png'),
      urls => Response.json({ held: urls.filter(url => url.includes('held')).map(url => ({ url })) })
    );
    try {
      const result = await downloadRoleplayStoryBundle({
        story: [
          beat({ id: 'a', stillStatus: 'completed', imageUrl: at('held.png') }),
          beat({ id: 'b', stillStatus: 'completed', imageUrl: at('clear.png') }),
        ],
      });
      assert.deepEqual(stub.calls, [at('clear.png')], 'the held still is never fetched');
      assert.equal(result.stills, 1);
      assert.equal(result.adultHeldLeftOut, 1);
      assert.equal(result.message, "1 withheld picture left out — the adult check hasn't passed it.");
      const files = buildZipBlob.mock.calls[0]!.arguments[0] as Array<{
        filename: string;
        data: Uint8Array;
      }>;
      const note = files.find(file => file.filename === 'left-out.txt');
      assert.equal(new TextDecoder().decode(note!.data).trim(), result.message);
    } finally {
      stub.restore();
    }
  });

  it('a clip still waiting for its picture check is left out as waiting, with the check’s state', async () => {
    installDom();
    const stub = installFetchStub(
      () => binaryResponse('bytes', 'video/mp4'),
      urls =>
        Response.json({
          held: urls.map(url => ({ url, why: UNTRACED_WAITING_WHY })),
          checkNote: PICTURE_CHECK_NOT_READY_NOTE,
        })
    );
    try {
      const result = await downloadRoleplayStoryBundle({
        story: [beat({ clipStatus: 'completed', clipUrl: at('clip.mp4') })],
      });
      assert.equal(result.clips, 0);
      assert.deepEqual(stub.calls, []);
      assert.match(result.message, /^1 item left out — still waiting for the picture check/);
      assert.match(result.message, /The picture check can’t run yet: Heal & ready shows what it needs\.$/);
    } finally {
      stub.restore();
    }
  });

  it('asks about the take a beat’s job made, too (its kept copy, as a ZIP asks)', async () => {
    installDom();
    galleryEntries = [{ id: 'g1', promptId: 'prompt-1' } as ComfyGalleryEntry];
    galleryEntryLightboxUrls.mock.mockImplementation(() => [at('still.jpg')]);
    const stub = installFetchStub(
      () => binaryResponse('bytes', 'image/jpeg'),
      urls =>
        Response.json({
          held: urls.filter(url => url.startsWith('/api/gallery/media/')).map(url => ({ url })),
        })
    );
    try {
      const result = await downloadRoleplayStoryBundle({ story: [beat({ promptId: 'prompt-1' })] });
      assert.ok(stub.asks.flat().includes('/api/gallery/media/g1?variant=original'));
      assert.equal(result.stills, 0);
      assert.equal(result.adultHeldLeftOut, 1);
    } finally {
      stub.restore();
    }
  });

  it('a clip made in the page (a blob: address) is left out: the server can’t clear it', async () => {
    installDom();
    const stub = installFetchStub(() => binaryResponse('bytes', 'video/mp4'));
    try {
      const result = await downloadRoleplayStoryBundle({
        story: [beat({ clipStatus: 'completed', clipUrl: 'blob:http://castcut.test/abc' })],
      });
      assert.equal(result.clips, 0);
      assert.deepEqual(stub.calls, []);
      assert.match(result.message, /^1 item left out — it was made in the page or comes from outside the app, so the picture check can't clear it\.$/);
    } finally {
      stub.restore();
    }
  });

  it('no answer from the server (signed out, the list unreadable): no ZIP is made', async () => {
    installDom();
    for (const status of [401, 503]) {
      buildZipBlob.mock.resetCalls();
      const stub = installFetchStub(
        () => binaryResponse('bytes', 'image/png'),
        () => Response.json({ error: 'no' }, { status })
      );
      try {
        await assert.rejects(
          () =>
            downloadRoleplayStoryBundle({
              story: [beat({ stillStatus: 'completed', imageUrl: at('x.png') })],
            }),
          /This ZIP can't leave the app/
        );
        assert.deepEqual(stub.calls, []);
        assert.equal(buildZipBlob.mock.calls.length, 0);
      } finally {
        stub.restore();
      }
    }
  });

  it('a single download the server holds is refused with the reason, never fetched', async () => {
    const { downloads } = installDom();
    const stub = installFetchStub(
      () => binaryResponse('bytes', 'image/png'),
      urls => Response.json({ held: urls.map(url => ({ url, why: UNTRACED_WAITING_WHY })) })
    );
    try {
      await assert.rejects(
        () => downloadRoleplayUrl(at('x.png'), 'x.png'),
        /^Error: 1 picture left out — still waiting for the picture check/
      );
      assert.deepEqual(stub.calls, []);
      assert.deepEqual(downloads, []);
    } finally {
      stub.restore();
    }
  });

  it('a single download the page itself holds is refused without asking', async () => {
    installDom();
    galleryEntries = [
      {
        id: 'g1',
        promptId: 'p1',
        images: [{ filename: 'x.png', subfolder: '', type: 'output' }],
        adultCheck: { state: 'withheld', at: 1 },
      } as unknown as ComfyGalleryEntry,
    ];
    const stub = installFetchStub(() => binaryResponse('bytes', 'image/png'));
    try {
      await assert.rejects(
        () => downloadRoleplayUrl(at('x.png'), 'x.png'),
        /1 withheld picture left out/
      );
      assert.deepEqual(stub.calls, []);
      assert.deepEqual(stub.asks, []);
    } finally {
      stub.restore();
    }
  });
});
