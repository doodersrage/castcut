'use client';

import { useEffect, useState } from 'react';
import { BUILTIN_TOOL_PLUGINS } from '@/lib/app/tool-plugin-registry';
import { APP_NAV_GROUPS, type AppNavLink } from '@/lib/app/nav-catalog';
import { PLUGIN_MANIFEST_UPDATED_EVENT } from '@/lib/plugin/manifest';

const NO_LINKS: AppNavLink[] = [];

/**
 * The links a person added with a bookmark or an installed plugin, read once the page is idle and
 * again when a plugin changes. Shared by the sidebar and Castcut's More menu.
 */
export function usePluginNavLinks(ready = true): AppNavLink[] {
  const [links, setLinks] = useState<AppNavLink[]>(NO_LINKS);

  useEffect(() => {
    if (!ready) return;
    const builtinIds = new Set(BUILTIN_TOOL_PLUGINS.map(entry => entry.id));
    const knownHrefs = new Set(
      APP_NAV_GROUPS.flatMap(group => group.links.map(link => link.href.split('?')[0] ?? link.href))
    );

    const load = () => {
      void Promise.all([
        import('@/lib/app/tool-plugin-registry'),
        import('@/lib/plugin/manifest'),
      ]).then(([{ loadToolPlugins }, { navLinksFromInstalledPlugins }]) => {
        const bookmarks = loadToolPlugins()
          .filter(
            entry =>
              !builtinIds.has(entry.id) && !knownHrefs.has(entry.href.split('?')[0] ?? entry.href)
          )
          .map(({ href, label, description }) => ({ href, label, description }));
        setLinks([...bookmarks, ...navLinksFromInstalledPlugins()]);
      });
    };

    window.addEventListener(PLUGIN_MANIFEST_UPDATED_EVENT, load);
    const idle = typeof window.requestIdleCallback === 'function';
    const id = idle
      ? window.requestIdleCallback(load, { timeout: 5000 })
      : window.setTimeout(load, 1500);
    return () => {
      if (idle) window.cancelIdleCallback(id);
      else window.clearTimeout(id);
      window.removeEventListener(PLUGIN_MANIFEST_UPDATED_EVENT, load);
    };
  }, [ready]);

  return links;
}
