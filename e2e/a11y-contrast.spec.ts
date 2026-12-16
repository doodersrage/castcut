import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { NORA, SETTINGS } from './helpers/demo-install';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Contrast and WCAG 2 A/AA check on the main pages (owner, 2026-12-11: "add the screen-measured
 * contrast check to CI for the main pages, so the 3,000 nodes axe skips are covered"). Each page ×
 * theme × size, on the demo install (e2e/helpers/demo-install.ts, as the README pictures):
 * - fails on any axe WCAG 2 A/AA violation (wcag2a, wcag2aa, wcag21a, wcag21aa), contrast included;
 * - fails on any text axe marked "needs review" for contrast (a background it can't settle: a
 *   ::before panel, a picture, a gradient — about 3,000 nodes over these views) whose contrast
 *   measured from the screen is below 4.5:1, or 3:1 for large text (24 px, or 18.66 px bold).
 *   The text is made transparent, the page screenshotted, and the text colour (times its
 *   opacity) compared with each background pixel under its text; the median counts. A reading
 *   near the line is taken again with the element scrolled to the middle of the viewport, where
 *   it sits, not in a full-page shot, where a pinned bar can land over it. Text still covered by
 *   another element there is listed as covered, not measured (the report's false readings,
 *   2026-12-11: text under the phone's pinned bars read 1.1–2.7:1);
 * - fails on placeholder text below 4.5:1 (axe skips ::placeholder).
 * Every view also writes one JSON line to A11Y_REPORT (default test-results/a11y-contrast.jsonl):
 * what it measured, what failed, what was covered. A11Y_SHOTS=<dir> saves crops of the rechecked
 * text. The survey and its findings: castcut-release-check/report-a11y-contrast-2026-12-11.md.
 */

const REPORT = resolve(process.env.A11Y_REPORT ?? 'test-results/a11y-contrast.jsonl');
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1440, height: 900 };
const THEMES = ['light', 'dark'] as const;

const GALLERY = [1, 2, 3].map(n => ({
  id: `demo-gallery-${n}`,
  promptId: `demo-gallery-${n}`,
  prompt: 'Nora on the rooftop at dusk',
  model: 'qwen-image-2512',
  tool: 'day',
  comfyUrl: FAKE_COMFY_URL,
  status: 'completed',
  queuedAt: Date.now() - n * 60_000,
  completedAt: Date.now() - n * 60_000,
  images: [{ filename: `demo-gallery-${n}.png`, subfolder: '', type: 'output' }],
}));

const DESK_PAGES = [
  { name: 'Film', path: '/play' },
  { name: 'Short', path: `/day?character=${NORA}` },
  { name: 'Shot', path: `/scene?character=${NORA}` },
  { name: 'Story', path: `/story?character=${NORA}` },
  { name: 'Script', path: `/script?character=${NORA}` },
  { name: 'Cut', path: '/cut?from=day' },
  { name: 'Outfit', path: `/fitting?character=${NORA}` },
  { name: 'Cast', path: `/characters/${NORA}` },
  { name: 'Gallery', path: '/gallery' },
];
const PHONE_PAGES = [
  { name: 'phone Short', path: `/m/day?character=${NORA}` },
  { name: 'phone Shot', path: `/m/scene?character=${NORA}` },
];

async function openDemo(page: Page, path: string, theme: string): Promise<void> {
  const baseURL = test.info().project.use.baseURL ?? 'http://127.0.0.1:47832';
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme as 'light' | 'dark' });
  await page
    .context()
    .addCookies([{ name: 'comfy-workspace-mode-v1', value: 'play', url: new URL(baseURL).origin }]);
  await page.addInitScript(
    ({ characterId, theme, gallery }) => {
      try {
        localStorage.setItem('comfy-app-theme-v1', theme);
        localStorage.setItem('comfy-workspace-mode-v1', 'play');
        localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
        localStorage.setItem(
          'comfy-play-metrics-v1',
          JSON.stringify({ version: 1, firstFilmCutAt: Date.now() })
        );
        sessionStorage.setItem(
          'play-campaign-v1',
          JSON.stringify({ version: 1, characterId, stepIndex: 3, updatedAt: Date.now() })
        );
        if (location.pathname.startsWith('/gallery')) {
          localStorage.setItem('comfyui-gallery-v1', JSON.stringify(gallery));
        }
      } catch {
        /* storage unavailable */
      }
    },
    { characterId: NORA, theme, gallery: GALLERY }
  );
  await isolateServerStorage(page);
  await page.goto('/manifest.json');
  await seedSettingsCacheOnNextLoad(page, SETTINGS);
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  for (let i = 0, last = ''; i < 20; i += 1) {
    await page.waitForLoadState('domcontentloaded');
    if (page.url() === last) break;
    last = page.url();
    await page.waitForTimeout(500);
  }
  await dismissBlockingOverlays(page);
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  await page
    .getByRole('status', { name: /Loading/i })
    .first()
    .waitFor({ state: 'detached', timeout: 15_000 })
    .catch(() => undefined);
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
      undefined,
      { timeout: 10_000 }
    )
    .catch(() => undefined);
  await page.waitForTimeout(800);
}

/** Facts about one element that axe flagged, read in the page (selector from axe's target). */
async function describeNodes(page: Page, selectors: string[]) {
  return page.evaluate(sels => {
    const probe = document.createElement('span');
    document.body.appendChild(probe);
    const norm = (value: string) => {
      probe.style.color = '';
      probe.style.color = value;
      return probe.style.color ? getComputedStyle(probe).color : '';
    };
    // Tokens on :root (and the theme's own selector) by their resolved colour.
    const rootStyle = getComputedStyle(document.documentElement);
    const names = new Set<string>();
    for (const sheet of [...document.styleSheets]) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      const walk = (list: CSSRuleList) => {
        for (const rule of [...list]) {
          if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) walk((rule as CSSGroupingRule).cssRules);
          if (rule instanceof CSSStyleRule) {
            for (const prop of [...rule.style]) if (prop.startsWith('--')) names.add(prop);
          }
        }
      };
      walk(rules);
    }
    const tokensByColour = new Map<string, string[]>();
    for (const name of names) {
      const raw = rootStyle.getPropertyValue(name).trim();
      if (!raw || raw.length > 80) continue;
      const colour = norm(raw);
      if (!colour) continue;
      tokensByColour.set(colour, [...(tokensByColour.get(colour) ?? []), name]);
    }
    const colourClass = (cls: string) =>
      /^(?:[a-z0-9-]+:)*(?:text-|type-|placeholder|opacity-)/.test(cls) ||
      /(?:muted|faint|subtle|caption|hint|dim|secondary)/.test(cls);
    const out = sels.map(sel => {
      let el: Element | null = null;
      try {
        el = document.querySelector(sel);
      } catch {
        /* selector inside shadow/iframe */
      }
      if (!el) return { selector: sel, found: false };
      const style = getComputedStyle(el);
      let source: { tag: string; classes: string[] } | null = null;
      for (let node: Element | null = el; node; node = node.parentElement) {
        const classes = [...node.classList].filter(colourClass);
        if (classes.length) {
          source = { tag: node.tagName.toLowerCase(), classes };
          break;
        }
      }
      return {
        selector: sel,
        found: true,
        text: ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.getAttribute('value') || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80),
        testid: el.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
        tag: el.tagName.toLowerCase(),
        classes: [...el.classList].slice(0, 30),
        colourSource: source,
        color: style.color,
        opacity: style.opacity,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        tokens: tokensByColour.get(style.color) ?? [],
      };
    });
    probe.remove();
    return out;
  }, selectors);
}

/** Placeholder text against its field (axe skips ::placeholder). */
async function placeholderFindings(page: Page) {
  return page.evaluate(() => {
    const parse = (c: string) => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
      return { r: p[0]!, g: p[1]!, b: p[2]!, a: p[3] ?? 1 };
    };
    const lum = (c: { r: number; g: number; b: number }) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    };
    const blend = (top: { r: number; g: number; b: number; a: number }, under: { r: number; g: number; b: number }) => ({
      r: top.r * top.a + under.r * (1 - top.a),
      g: top.g * top.a + under.g * (1 - top.a),
      b: top.b * top.a + under.b * (1 - top.a),
    });
    const backdrop = (el: Element) => {
      const layers: { r: number; g: number; b: number; a: number }[] = [];
      for (let node: Element | null = el; node; node = node.parentElement) {
        const c = parse(getComputedStyle(node).backgroundColor);
        if (c && c.a > 0) {
          layers.push(c);
          if (c.a >= 1) break;
        }
      }
      let base = document.documentElement.dataset.theme === 'dark' ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 };
      for (const layer of layers.reverse()) base = blend(layer, base);
      return base;
    };
    const fields = [...document.querySelectorAll('input[placeholder], textarea[placeholder]')].filter(el => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !(el as HTMLInputElement).value;
    });
    return fields
      .map(el => {
        const ph = parse(getComputedStyle(el, '::placeholder').color);
        if (!ph) return null;
        const bg = backdrop(el);
        const fg = blend(ph, bg);
        const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        const ratio = (a! + 0.05) / (b! + 0.05);
        return {
          ratio: Math.round(ratio * 100) / 100,
          placeholderColor: getComputedStyle(el, '::placeholder').color,
          background: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
          fontSize: getComputedStyle(el).fontSize,
          text: el.getAttribute('placeholder')!.slice(0, 80),
          testid: el.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
          classes: [...el.classList].filter(c => /placeholder/.test(c)),
        };
      })
      .filter(f => f && f.ratio < 4.5);
  });
}

/**
 * The background a text really sits on, read from pixels: the flagged elements' text is made
 * transparent, a full-page screenshot taken, and the pixels under each element's own text
 * (its direct text nodes' boxes) compared with its text colour (times opacity). Returns the
 * median and the 10th-percentile (worst tenth) contrast over those pixels.
 */
async function sampleBackgrounds(page: Page, selectors: string[]) {
  if (!selectors.length) return [];
  await page.evaluate(() => window.scrollTo(0, 0));
  const boxes = await page.evaluate(sels => {
    const sx = window.scrollX;
    const sy = window.scrollY;
    return sels.map((sel, index) => {
      // axe's selector, only when it names exactly one element (a measurement of the wrong one is
      // worse than none).
      let found: NodeListOf<Element>;
      try {
        found = document.querySelectorAll(sel);
      } catch {
        return null;
      }
      if (found.length !== 1) return null;
      const el = found[0]!;
      el.setAttribute('data-a11y-n', String(index));
      const rects: { x: number; y: number; w: number; h: number }[] = [];
      for (const child of [...el.childNodes]) {
        if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(child);
        for (const r of [...range.getClientRects()]) {
          if (r.width > 0 && r.height > 0) rects.push({ x: r.left + sx, y: r.top + sy, w: r.width, h: r.height });
        }
      }
      // No text of its own: a field's value is drawn in its box; anything else (an icon, a
      // picture, an sr-only child's parent) has no text here to measure — its box would read the
      // picture as the background (the brand mark's 1.09:1, 2026-12-11).
      if (!rects.length && /^(?:input|select|textarea)$/.test(el.tagName.toLowerCase())) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) rects.push({ x: r.left + sx, y: r.top + sy, w: r.width, h: r.height });
      }
      let opacity = 1;
      for (let node: Element | null = el; node; node = node.parentElement) {
        opacity *= Number(getComputedStyle(node).opacity) || 1;
      }
      return { rects, color: getComputedStyle(el).color, opacity };
    });
  }, selectors);
  const style = await page.addStyleTag({
    content:
      '[data-a11y-n],[data-a11y-n] *{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important;caret-color:transparent!important}',
  });
  await page.waitForTimeout(100);
  const png = await page.screenshot({ fullPage: true, animations: 'disabled' });
  await style.evaluate(node => node.remove());
  return page.evaluate(
    async ({ b64, boxes }) => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      const lin = (v: number) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      const lum = (r: number, g: number, b: number) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      return boxes.map(box => {
        if (!box || !box.rects.length) return null;
        const m = box.color.match(/rgba?\(([^)]+)\)/);
        if (!m) return null;
        const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
        const a = (p[3] ?? 1) * box.opacity;
        const ratios: number[] = [];
        let sum = [0, 0, 0];
        for (const rect of box.rects) {
          const x = Math.max(0, Math.floor(rect.x));
          const y = Math.max(0, Math.floor(rect.y));
          const w = Math.min(bitmap.width - x, Math.ceil(rect.w));
          const h = Math.min(bitmap.height - y, Math.ceil(rect.h));
          if (w <= 0 || h <= 0) continue;
          const data = ctx.getImageData(x, y, w, h).data;
          for (let i = 0; i < data.length; i += 4 * 3) {
            const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
            sum = [sum[0]! + r, sum[1]! + g, sum[2]! + b];
            const fr = p[0]! * a + r * (1 - a);
            const fg = p[1]! * a + g * (1 - a);
            const fb = p[2]! * a + b * (1 - a);
            const [hi, lo] = [lum(fr, fg, fb), lum(r, g, b)].sort((u, v) => v - u);
            ratios.push((hi! + 0.05) / (lo! + 0.05));
          }
        }
        if (!ratios.length) return null;
        ratios.sort((u, v) => u - v);
        const n = ratios.length;
        const hex = sum
          .map(v => Math.round(v / n).toString(16).padStart(2, '0'))
          .join('');
        return {
          pxMedian: Math.round(ratios[Math.floor(n / 2)]! * 100) / 100,
          pxP10: Math.round(ratios[Math.floor(n / 10)]! * 100) / 100,
          pxMeanBg: `#${hex}`,
          pxSamples: n,
        };
      });
    },
    { b64: png.toString('base64'), boxes }
  );
}

/**
 * One reading near or below the line, taken again where the text sits: scrolled to the middle of
 * the viewport (no full-page relayout, so pinned bars stay pinned), its text hidden for a clip
 * screenshot of its own text boxes. Text another element still covers there is "covered" (not
 * measured). A11Y_SHOTS: a padded crop of it is saved for a person to look at.
 */
async function recheckInView(page: Page, index: number, label: string) {
  const el = page.locator(`[data-a11y-n="${index}"]`);
  if (!(await el.count())) return { viewRecheck: 'gone' };
  await el
    .first()
    .evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest' }))
    .catch(() => undefined);
  await page.waitForTimeout(150);
  const info = await el.first().evaluate(node => {
    const rects: { x: number; y: number; w: number; h: number }[] = [];
    for (const child of [...node.childNodes]) {
      if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(child);
      for (const r of [...range.getClientRects()]) {
        if (r.width > 0 && r.height > 0) rects.push({ x: r.left, y: r.top, w: r.width, h: r.height });
      }
    }
    if (!rects.length && /^(?:input|select|textarea)$/.test(node.tagName.toLowerCase())) {
      const r = node.getBoundingClientRect();
      rects.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    }
    let opacity = 1;
    for (let n: Element | null = node; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity) || 1;
    // Covered: the element on top at a text box's centre is neither this one nor inside it.
    let coveredBy: string | null = null;
    for (const r of rects) {
      const top = document.elementFromPoint(r.x + r.w / 2, r.y + r.h / 2);
      if (top && top !== node && !node.contains(top) && !top.contains(node)) {
        coveredBy =
          top.closest('[data-testid]')?.getAttribute('data-testid') ??
          `${top.tagName.toLowerCase()}.${[...top.classList].slice(0, 3).join('.')}`;
        break;
      }
    }
    return { rects, color: getComputedStyle(node).color, opacity, vw: innerWidth, vh: innerHeight, coveredBy };
  });
  if (info.coveredBy) return { viewRecheck: 'covered', coveredBy: info.coveredBy };
  if (!info.rects.length) return { viewRecheck: 'no-text' };
  const x0 = Math.max(0, Math.floor(Math.min(...info.rects.map(r => r.x))));
  const y0 = Math.max(0, Math.floor(Math.min(...info.rects.map(r => r.y))));
  const x1 = Math.min(info.vw, Math.ceil(Math.max(...info.rects.map(r => r.x + r.w))));
  const y1 = Math.min(info.vh, Math.ceil(Math.max(...info.rects.map(r => r.y + r.h))));
  if (x1 - x0 < 1 || y1 - y0 < 1) return { viewRecheck: 'off-screen' };
  const sel = `[data-a11y-n="${index}"]`;
  const style = await page.addStyleTag({
    content: `${sel},${sel} *{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important}`,
  });
  await page.waitForTimeout(50);
  const png = await page.screenshot({ clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, animations: 'disabled' });
  await style.evaluate(node => node.remove());
  if (process.env.A11Y_SHOTS) {
    const pad = 24;
    const cx = Math.max(0, x0 - pad);
    const cy = Math.max(0, y0 - pad);
    mkdirSync(resolve(process.env.A11Y_SHOTS, 'crops'), { recursive: true });
    await page.screenshot({
      path: resolve(process.env.A11Y_SHOTS, 'crops', `${label.replace(/\s+/g, '_')}-${index}.png`),
      clip: { x: cx, y: cy, width: Math.min(info.vw, x1 + pad) - cx, height: Math.min(info.vh, y1 + pad) - cy },
    });
  }
  const rects = info.rects.map(r => ({ x: r.x - x0, y: r.y - y0, w: r.w, h: r.h }));
  const [result] = await page.evaluate(
    async ({ b64, rects, color, opacity }) => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      const lin = (v: number) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      const lum = (r: number, g: number, b: number) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      const m = color.match(/rgba?\(([^)]+)\)/)!;
      const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
      const a = (p[3] ?? 1) * opacity;
      const ratios: number[] = [];
      let sum = [0, 0, 0];
      for (const rect of rects) {
        const x = Math.max(0, Math.floor(rect.x));
        const y = Math.max(0, Math.floor(rect.y));
        const w = Math.min(bitmap.width - x, Math.ceil(rect.w));
        const h = Math.min(bitmap.height - y, Math.ceil(rect.h));
        if (w <= 0 || h <= 0) continue;
        const data = ctx.getImageData(x, y, w, h).data;
        for (let i = 0; i < data.length; i += 4) {
          const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
          sum = [sum[0]! + r, sum[1]! + g, sum[2]! + b];
          const [hi, lo] = [
            lum(p[0]! * a + r * (1 - a), p[1]! * a + g * (1 - a), p[2]! * a + b * (1 - a)),
            lum(r, g, b),
          ].sort((u, v) => v - u);
          ratios.push((hi! + 0.05) / (lo! + 0.05));
        }
      }
      ratios.sort((u, v) => u - v);
      const n = ratios.length || 1;
      return [
        {
          viewMedian: Math.round((ratios[Math.floor(n / 2)] ?? 0) * 100) / 100,
          viewP10: Math.round((ratios[Math.floor(n / 10)] ?? 0) * 100) / 100,
          viewMeanBg: `#${sum.map(v => Math.round(v / n).toString(16).padStart(2, '0')).join('')}`,
        },
      ];
    },
    { b64: png.toString('base64'), rects, color: info.color, opacity: info.opacity }
  );
  return { ...result, crop: `${label.replace(/\s+/g, '_')}-${index}.png` };
}


type Finding = Record<string, unknown>;

/** 4.5:1, or 3:1 for large text (24 px and up, or 18.66 px and up at weight 700+). */
function neededRatio(fontSize: unknown, fontWeight: unknown): number {
  const size = parseFloat(String(fontSize ?? '14'));
  const weight = Number(fontWeight ?? 400);
  return size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
}

/** A failure as one readable line: where, what text, measured against needed. */
function describeFailure(view: string, node: Finding): string {
  const text = String(node.text ?? '').slice(0, 60);
  const where = node.testid ? ` [${node.testid}]` : '';
  return `${view}: "${text}"${where} ${node.measured}:1 < ${node.needed}:1 (${node.color} over ${node.background ?? '?'}; ${node.how})`;
}

/**
 * A tray notice over the page, as the server's "Adult marks are tied to each picture now" said on
 * 2026-12-11 (3.98:1 on phone Story in dark, over a picture, before notices were solid in dark):
 * /api/notices answers with it, and the tray's 6.5 s timer that would hide it mid-measure is held.
 */
async function showServerNotice(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const plain = window.setTimeout.bind(window);
    // Only the tray's default lifetime (system-tray-messages.ts DEFAULT_TTL_MS).
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) =>
      delay === 6500 ? 0 : plain(handler, delay, ...rest)) as typeof window.setTimeout;
  });
  await page.route(/\/api\/notices(?:\?.*)?$/, route =>
    route.fulfill({
      json: {
        seq: 1,
        notices: [
          {
            seq: 1,
            key: 'adult-hash-rollout',
            at: Date.now(),
            title: 'Adult marks are tied to each picture now',
            body: "Adult marks tied to each picture's content: 3 unchanged since the mark (hashed, kept), 0 changed after the mark (held for the adult check again), 0 file missing (left; checked when it comes back).",
            tone: 'success',
          },
        ],
      },
    })
  );
}

async function check(
  page: Page,
  name: string,
  path: string,
  theme: string,
  size: { width: number; height: number },
  options: { notice?: boolean } = {}
) {
  const view = `${name} · ${theme} · ${size.width}${options.notice ? ' · notice' : ''}`;
  await page.setViewportSize(size);
  if (options.notice) await showServerNotice(page);
  await openDemo(page, path, theme);
  if (options.notice) {
    await expect(page.getByTestId('system-tray').getByText(/Adult marks are tied/)).toBeVisible({ timeout: 30_000 });
  }
  const resolvedTheme = await page.evaluate(() => document.documentElement.dataset.theme ?? null);
  expect(resolvedTheme, `${view}: the theme took`).toBe(theme);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();

  // axe's own contrast violations (it settled the background and the text fails).
  const contrast = results.violations.find(v => v.id === 'color-contrast')?.nodes ?? [];
  const contrastFacts = await describeNodes(page, contrast.map(n => String(n.target[n.target.length - 1])));
  const failures: Finding[] = contrast.map((node, index) => {
    const data = (node.any[0]?.data ?? {}) as Record<string, unknown>;
    return {
      ...contrastFacts[index],
      measured: data.contrastRatio,
      needed: data.expectedContrastRatio,
      background: data.bgColor,
      how: 'axe',
    };
  });

  // Every "needs review" node, measured from the screen.
  const review = results.incomplete.find(v => v.id === 'color-contrast')?.nodes ?? [];
  const selectors = review.map(n => String(n.target[n.target.length - 1]));
  const facts = await describeNodes(page, selectors);
  const sampled = await sampleBackgrounds(page, selectors);
  const covered: Finding[] = [];
  const readings: Finding[] = [];
  let measured = 0;
  for (const [index, fact] of facts.entries()) {
    const node: Finding = { ...fact, ...(sampled[index] ?? {}), reason: (review[index]!.any[0]?.data as { messageKey?: string } | undefined)?.messageKey ?? null };
    if (typeof node.pxMedian !== 'number') continue;
    measured += 1;
    const needed = neededRatio(node.fontSize, node.fontWeight);
    readings.push(node);
    if (node.pxMedian >= needed + 0.3) continue;
    // Near or below the line: measured again where it sits.
    Object.assign(node, await recheckInView(page, index, `${name}-${theme}-${size.width}`));
    if (node.viewRecheck === 'covered') {
      covered.push(node);
      continue;
    }
    const ratio = typeof node.viewMedian === 'number' ? node.viewMedian : node.pxMedian;
    if (ratio < needed) {
      failures.push({
        ...node,
        measured: ratio,
        needed,
        background: node.viewMeanBg ?? node.pxMeanBg,
        how: typeof node.viewMedian === 'number' ? 'screen, in view' : 'screen, full page',
      });
    }
  }

  const placeholders = await placeholderFindings(page);
  for (const field of placeholders) {
    if (!field) continue;
    failures.push({
      text: `placeholder "${field.text}"`,
      testid: field.testid,
      color: field.placeholderColor,
      measured: field.ratio,
      needed: 4.5,
      background: field.background,
      how: 'placeholder',
    });
  }
  const otherViolations = results.violations
    .filter(v => v.id !== 'color-contrast')
    .map(v => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      count: v.nodes.length,
      examples: v.nodes.slice(0, 3).map(n => ({ target: n.target.join(' '), html: n.html.slice(0, 160) })),
    }));

  if (process.env.A11Y_SHOTS) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: resolve(process.env.A11Y_SHOTS, `${name}-${theme}-${size.width}.png`.replace(/\s+/g, '_')),
    });
  }
  mkdirSync(dirname(REPORT), { recursive: true });
  appendFileSync(
    REPORT,
    `${JSON.stringify({
      page: name,
      path,
      url: page.url(),
      theme,
      size: `${size.width}x${size.height}`,
      notice: Boolean(options.notice),
      needsReview: review.length,
      measured,
      // The ten lowest screen readings (in view where taken again), for the report.
      lowest: readings
        .map(node => ({
          text: String(node.text ?? '').slice(0, 60),
          testid: node.testid,
          classes: (node.colourSource as { classes?: string[] } | null)?.classes ?? [],
          color: node.color,
          fontSize: node.fontSize,
          ratio: typeof node.viewMedian === 'number' ? node.viewMedian : node.pxMedian,
          fullPage: node.pxMedian,
          inView: node.viewMedian ?? null,
          background: node.viewMeanBg ?? node.pxMeanBg,
        }))
        .sort((a, b) => Number(a.ratio) - Number(b.ratio))
        .slice(0, 10),
      failures,
      covered,
      otherViolations,
    })}\n`
  );
  test.info().annotations.push({
    type: 'a11y',
    description: `${view}: ${review.length} needs review, ${measured} measured, ${failures.length} below, ${covered.length} covered, ${otherViolations.length} other rules`,
  });
  expect.soft(failures.map(node => describeFailure(view, node)), `${view}: text below its contrast`).toEqual([]);
  expect.soft(
    otherViolations.map(v => `${view}: ${v.id} (${v.impact}, ${v.count}) ${v.help} — ${v.examples.map(e => e.target).join(' | ')}`),
    `${view}: WCAG 2 A/AA violations`
  ).toEqual([]);
}

test.describe('contrast and WCAG 2 A/AA on the main pages', () => {
  for (const theme of THEMES) {
    for (const size of [DESK, PHONE]) {
      for (const target of DESK_PAGES) {
        test(`${target.name} ${theme} ${size.width}`, async ({ page }) => {
          test.setTimeout(120_000);
          await check(page, target.name, target.path, theme, size);
        });
      }
    }
    for (const target of PHONE_PAGES) {
      test(`${target.name} ${theme} ${PHONE.width}`, async ({ page }) => {
        test.setTimeout(120_000);
        await check(page, target.name, target.path, theme, PHONE);
      });
    }
    // A tray notice over a picture (the see-through notice measured 3.98:1 here in dark).
    for (const target of DESK_PAGES.filter(p => p.name === 'Story' || p.name === 'Shot')) {
      test(`${target.name} ${theme} ${PHONE.width} with a notice`, async ({ page }) => {
        test.setTimeout(120_000);
        await check(page, target.name, target.path, theme, PHONE, { notice: true });
      });
    }
  }
});

// Short's phase strip on a phone scrolls sideways; its chips aren't focusable, so the strip is a
// tab stop with a name, a visible focus ring, and the arrow keys scroll it (owner, 2026-12-11).
test('Short phase strip on a phone: reachable and scrollable from the keyboard', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await openDemo(page, `/day?character=${NORA}`, 'light');
  const strip = page.getByTestId('day-play-phases-strip').first();
  await expect(strip).toHaveAttribute('tabindex', '0');
  await expect(strip).toHaveAttribute('role', 'region');
  await expect(strip).toHaveAccessibleName(/phases/);
  await strip.scrollIntoViewIfNeeded();
  await page.keyboard.press('Shift');
  await strip.focus();
  expect(await strip.evaluate(n => getComputedStyle(n).outlineStyle)).toBe('solid');
  await page.keyboard.press('End');
  await expect.poll(() => strip.evaluate(n => n.scrollLeft)).toBeGreaterThan(0);
  await page.keyboard.press('Home');
  await expect.poll(() => strip.evaluate(n => n.scrollLeft)).toBe(0);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => strip.evaluate(n => n.scrollLeft)).toBeGreaterThan(0);
  // Wide, it wraps: no empty tab stop.
  await page.setViewportSize(DESK);
  await expect(strip).not.toHaveAttribute('tabindex', '0');
});

// The clickable rule's tokens (docs/ui-clickables.md, line 10 and Choice): the focus ring is at
// least 3:1 against the page and card backgrounds, and a picked Choice value's border at least
// 3:1 against its track and against its own raised fill, in both themes and on Cut's dark
// surround (WCAG 1.4.11, non-text contrast).
for (const theme of THEMES) {
  test(`clickable tokens: focus ring and picked-value border at 3:1 or more (${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(DESK);
    await openDemo(page, `/day?character=${NORA}`, theme);
    const pairs = await page.evaluate(() => {
      const rgba = (value: string): number[] => {
        const m = value.match(/rgba?\(([^)]+)\)/);
        if (!m) throw new Error(`not a colour: ${value}`);
        const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        return [parts[0], parts[1], parts[2], parts[3] ?? 1];
      };
      const resolve = (host: Element, prop: string, token: string, under?: number[]): number[] => {
        const probe = document.createElement('span');
        probe.style.setProperty(prop, `var(${token})`);
        host.appendChild(probe);
        const [r, g, b, a] = rgba(getComputedStyle(probe).getPropertyValue(prop));
        probe.remove();
        if (a >= 1 || !under) return [r, g, b];
        return [r, g, b].map((c, i) => c * a + under[i] * (1 - a));
      };
      const lum = ([r, g, b]: number[]) => {
        const f = (c: number) => {
          const s = c / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const ratio = (x: number[], y: number[]) => {
        const [a, b] = [lum(x), lum(y)].sort((p, q) => q - p);
        return Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100;
      };
      const out: Array<{ where: string; what: string; ratio: number }> = [];
      const surround = document.createElement('div');
      surround.className = 'cut-surround';
      document.body.appendChild(surround);
      for (const [where, host] of [
        ['page', document.body],
        ['Cut surround', surround],
      ] as const) {
        // Cut's surround is drawn on its own dark --bg-muted, not the page's --bg-base.
        const base = resolve(host, 'color', where === 'page' ? '--bg-base' : '--bg-muted');
        const card = resolve(host, 'color', '--bg-elevated', base);
        const ring = resolve(host, 'color', '--focus-ring');
        const track = resolve(host, 'color', '--pick-track');
        const raised = resolve(host, 'color', '--pick-raised');
        const border = resolve(host, 'color', '--pick-border');
        out.push({ where, what: 'focus ring on the page', ratio: ratio(ring, base) });
        out.push({ where, what: 'focus ring on a card', ratio: ratio(ring, card) });
        out.push({ where, what: 'focus ring on a picked value', ratio: ratio(ring, raised) });
        out.push({ where, what: 'focus ring on the picker track', ratio: ratio(ring, track) });
        if (where === 'page') {
          out.push({ where, what: 'picked border on the track', ratio: ratio(border, track) });
          out.push({ where, what: 'picked border on its fill', ratio: ratio(border, raised) });
        }
      }
      surround.remove();
      return out;
    });
    const low = pairs.filter(pair => pair.ratio < 3).map(pair => `${pair.where}: ${pair.what} ${pair.ratio}:1`);
    expect(low, JSON.stringify(pairs)).toEqual([]);
    // The tokens exist (an unset var would resolve to the default colour and could pass by luck).
    const set = await page.evaluate(() =>
      ['--focus-ring', '--pick-track', '--pick-raised', '--pick-border'].filter(
        name => !getComputedStyle(document.documentElement).getPropertyValue(name).trim()
      )
    );
    expect(set, 'tokens missing').toEqual([]);
  });
}
