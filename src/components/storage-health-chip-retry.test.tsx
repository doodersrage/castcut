/** #642: "Retry save" in Settings → Overview says it failed when the save is refused again. */
import assert from 'node:assert/strict';
import { it, mock } from 'node:test';
import { isValidElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';

let refused = true;
const said: string[] = [];
mock.module('@/hooks/useBrowserStorageHealth', {
  namedExports: {
    useBrowserStorageHealth: () => ({
      ready: true,
      lastSavedAt: null,
      lastError: 'quota exceeded',
      dirtyCount: 0,
    }),
  },
});
mock.module('@/lib/storage/browser-storage', {
  namedExports: {
    BROWSER_STORAGE_HEALTH_EVENT: 'health',
    flushBrowserStorageNow: async () => undefined,
    getBrowserStorageHealth: () => ({ lastError: refused ? 'quota exceeded' : null }),
    isGallerySaveRefused: () => false,
    readBrowserString: () => null,
    writeBrowserString: () => undefined,
  },
});
mock.module('@/lib/app/toast', {
  namedExports: { pushAppToast: ({ text }: { text: string }) => void said.push(text) },
});

type Props = { children?: ReactNode; onClick?: () => void };
function buttonNamed(node: ReactNode, name: string): Props | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = buttonNamed(child, name);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Props>(node)) return null;
  return node.props.children === name ? node.props : buttonNamed(node.props.children, name);
}

it('Retry save says whether the save went through', async () => {
  const { default: StorageHealthChip } = await import('./StorageHealthChip');
  let press = () => {};
  function Probe() {
    const tree = StorageHealthChip({});
    press = buttonNamed(tree, 'Retry save')!.onClick!;
    return tree;
  }
  renderToString(<Probe />);
  press();
  await new Promise(resolve => setTimeout(resolve, 20));
  refused = false;
  press();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(said, ['Storage flush failed', 'Storage flush complete']);
});
