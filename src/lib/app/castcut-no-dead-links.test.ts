/**
 * Round 141: Walk every Castcut navigation surface built from nav-catalog.ts and
 * tool-plugin-registry.ts and confirm every href resolves to a real Castcut route
 * (an existing src/app/<route>/page.tsx that passes appHasRoute).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { APP_NAV_GROUPS, APP_NAV_SETTINGS_LINK, flattenAppNavLinks } from './nav-catalog';
import { APP_HAS_PLAY, appHasRoute } from './profile';
import { BUILTIN_TOOL_PLUGINS } from './tool-plugin-registry';
import { moreMenuTools, openablePages } from '../play/more-tools';

function collectAppRoutes(dir: string, prefix = ''): Set<string> {
  const routes = new Set<string>();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const next = entry.name.startsWith('(') ? prefix : `${prefix}/${entry.name}`;
      for (const r of collectAppRoutes(full, next)) routes.add(r);
    } else if (entry.name === 'page.tsx') {
      routes.add(prefix || '/');
    }
  }
  return routes;
}

const realRoutes = collectAppRoutes(path.join(process.cwd(), 'src/app'));
const baseOf = (href: string) => (href.split(/[?#]/)[0] || '/').replace(/\/+$/, '') || '/';

describe('Castcut navigation has no dead links (Round 141)', () => {
  it('APP_NAV_GROUPS, flattenAppNavLinks, Settings, More, and filtered plugins point only to real routes', () => {
    const checked: Array<{ source: string; href: string }> = [];

    for (const group of APP_NAV_GROUPS) {
      for (const link of group.links) {
        checked.push({ source: `APP_NAV_GROUPS:${group.label}`, href: link.href });
      }
    }
    for (const link of flattenAppNavLinks()) {
      checked.push({ source: 'flattenAppNavLinks', href: link.href });
    }
    checked.push({ source: 'APP_NAV_SETTINGS_LINK', href: APP_NAV_SETTINGS_LINK.href });

    if (APP_HAS_PLAY) {
      const pages = openablePages([], appHasRoute);
      for (const link of pages) {
        checked.push({ source: 'openablePages', href: link.href });
      }
      const more = moreMenuTools(pages, []);
      for (const link of [...more.pinned, ...more.tools]) {
        checked.push({ source: 'moreMenuTools', href: link.href });
      }
    }

    for (const plugin of BUILTIN_TOOL_PLUGINS.filter(p => appHasRoute(p.href))) {
      checked.push({ source: `BUILTIN_TOOL_PLUGINS:${plugin.id}`, href: plugin.href });
    }

    assert.ok(checked.length > 0, 'expected navigation links to check');
    const dead = checked.filter(item => {
      const base = baseOf(item.href);
      return !realRoutes.has(base) || !appHasRoute(item.href);
    });
    assert.deepEqual(dead, [], `found dead Castcut navigation links: ${JSON.stringify(dead)}`);
  });
});
