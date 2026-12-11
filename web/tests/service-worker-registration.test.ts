import { afterEach, expect, it, vi } from 'vitest';

// The startup module loads after the page. When the page `load` event is already over,
// the worker must still register, or Settings → Notifications waits on it forever.
it('registers the service worker when the page finished loading first', async () => {
  const register = vi.fn(async () => ({}));
  vi.stubGlobal('navigator', { serviceWorker: { register } });
  vi.stubGlobal('location', { protocol: 'https:' });
  vi.stubGlobal('document', { readyState: 'complete' });
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  const { registerServiceWorker } = await import('../src/lib/serviceWorkerRegistration');
  registerServiceWorker();
  expect(register).toHaveBeenCalledWith('/service-worker.js', { scope: '/' });
});

afterEach(() => vi.unstubAllGlobals());
