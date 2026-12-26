import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Screens that need a detached container or async teardown manage their own root.
export { createRoot, type Root };

/** One page per suite. Mount a fresh container for each test, and close it
 * before restoring the test's clock or other dependencies. */
export function testPage() {
  let host: HTMLDivElement;
  let root: Root;

  return {
    mount() {
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
      return host;
    },
    render(node: ReactNode) {
      root.render(node);
    },
    remount() {
      act(() => root.unmount());
      root = createRoot(host);
    },
    unmount() {
      act(() => root.unmount());
      host.remove();
    },
  };
}
