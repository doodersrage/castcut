/**
 * Gallery favorite star contrast check (#1084): renders GalleryCardTopChrome and computes the
 * star's WCAG contrast ratio from the real CSS tokens in src/app/globals.css, composited over
 * both a pure light (#ffffff) and pure dark (#000000) picture.
 * Fails with the pre-9166d590 classes (`bg-[var(--bg-base)]/80 text-[var(--text-muted)]`).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { GalleryCardTopChrome } from '../../components/gallery/GalleryCardTopChrome';

type Rgb = [number, number, number];

function parseHex(hex: string): Rgb {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function readToken(css: string, blockRe: RegExp, name: string): string {
  const block = css.match(blockRe)?.[1] ?? '';
  const value = block.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1]?.trim();
  assert.ok(value, `token --${name} found in globals.css`);
  return value;
}

function composite(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function renderStarClass(): string {
  const html = renderToStaticMarkup(
    <GalleryCardTopChrome
      entry={
        {
          id: 'e1',
          favorite: false,
          prompt: 'test',
          imageUrl: '/x.png',
          createdAt: 1,
        } as never
      }
      layout="grid"
      previewUrl="/x.png"
      primaryMediaKind="image"
      aestheticScore={null as never}
      aestheticBusy={false}
      scoreWithVision={() => {}}
      onToggleFavorite={() => {}}
    />
  );
  const btn = html.match(/<button[^>]*data-gallery-fav[^>]*>/)?.[0];
  assert.ok(btn, 'star button rendered');
  return btn.match(/class="([^"]*)"/)?.[1] ?? '';
}

function measureContrast(
  classes: string,
  tokens: Record<string, string>,
  picture: Rgb
): number {
  const bgMatch = classes.match(/bg-\[var\(--([a-z-]+)\)\](?:\/(\d+))?/);
  const textMatch = classes.match(/text-\[var\(--([a-z-]+)\)\]/);
  assert.ok(bgMatch && textMatch, `expected bg/text token classes in: ${classes}`);
  const bgColor = parseHex(tokens[bgMatch[1]!]!);
  const alpha = bgMatch[2] ? Number(bgMatch[2]) / 100 : 1;
  const fgColor = parseHex(tokens[textMatch[1]!]!);
  return contrastRatio(fgColor, composite(bgColor, alpha, picture));
}

describe('Gallery favorite star contrast over light and dark pictures (#1084)', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');
  const darkTokens = {
    'bg-base': readToken(css, /:root\s*\{([\s\S]*?)\}/, 'bg-base'),
    'text-secondary': readToken(css, /:root\s*\{([\s\S]*?)\}/, 'text-secondary'),
    'text-muted': readToken(css, /:root\s*\{([\s\S]*?)\}/, 'text-muted'),
  };
  const lightTokens = {
    'bg-base': readToken(css, /\[data-theme='light'\]\s*\{([\s\S]*?)\}/, 'bg-base'),
    'text-secondary': readToken(css, /\[data-theme='light'\]\s*\{([\s\S]*?)\}/, 'text-secondary'),
    'text-muted': readToken(css, /\[data-theme='light'\]\s*\{([\s\S]*?)\}/, 'text-muted'),
  };
  const LIGHT_PICTURE: Rgb = [255, 255, 255];
  const DARK_PICTURE: Rgb = [0, 0, 0];

  it('current star stays >= 4.5:1 over both light and dark pictures in dark and light themes', () => {
    const classes = renderStarClass();
    assert.ok(!classes.includes('bg-[var(--bg-base)]/80'), 'star ground must be opaque');
    for (const [theme, tokens] of [
      ['dark', darkTokens],
      ['light', lightTokens],
    ] as const) {
      const overLight = measureContrast(classes, tokens, LIGHT_PICTURE);
      const overDark = measureContrast(classes, tokens, DARK_PICTURE);
      assert.ok(overLight >= 4.5, `${theme} over white: ${overLight.toFixed(2)} < 4.5`);
      assert.ok(overDark >= 4.5, `${theme} over black: ${overDark.toFixed(2)} < 4.5`);
    }
  });

  it('old pre-9166d590 star colours fail 4.5:1 in dark theme over a light picture', () => {
    const oldClasses = 'bg-[var(--bg-base)]/80 text-[var(--text-muted)]';
    const overLight = measureContrast(oldClasses, darkTokens, LIGHT_PICTURE);
    assert.ok(
      overLight < 4.5,
      `expected old colours over white to fail 4.5:1, got ${overLight.toFixed(2)}`
    );
  });
});
