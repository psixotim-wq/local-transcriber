import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

describe('service worker installation', () => {
  it('retains old cached assets for already-open pages after activation', async () => {
    const base = 'https://example.test/local-transcriber/';
    const oldAsset = `${base}assets/old.js`;
    const stores = new Map<string, Map<string, unknown>>([
      ['local-transcriber-v3', new Map([[oldAsset, 'old script']])],
      ['local-transcriber-v4', new Map()],
    ]);
    const handlers: Record<string, (event: any) => void> = {};
    const caches = {
      keys: async () => [...stores.keys()],
      delete: async (key: string) => stores.delete(key),
      open: async (name: string) => ({
        match: async (request: { url?: string } | string) => stores.get(name)?.get(typeof request === 'string' ? request : request.url!),
      }),
    };
    const self = { registration: { scope: base }, addEventListener: (type: string, cb: any) => { handlers[type] = cb; }, clients: { claim: async () => {} } };
    runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, caches, fetch: async () => { throw new Error('asset removed from server'); }, URL, Response });
    let activated!: Promise<unknown>;
    handlers.activate({ waitUntil: (promise: Promise<unknown>) => { activated = promise; } });
    await activated;
    let result!: Promise<unknown>;
    handlers.fetch({ request: { method: 'GET', url: oldAsset, mode: 'no-cors' }, respondWith: (promise: Promise<unknown>) => { result = promise; }, waitUntil: () => {} });
    await expect(result).resolves.toBe('old script');
  });
  it('does not overwrite the active release cache when a new install fails', async () => {
    const old = new Map([['https://example.test/local-transcriber/index.html', 'old shell']]);
    const stores = new Map<string, Map<string, unknown>>([['local-transcriber-v3', old]]);
    const handlers: Record<string, (event: any) => void> = {};
    const caches = {
      async open(name: string) {
        if (!stores.has(name)) stores.set(name, new Map());
        const store = stores.get(name)!;
        return { async put(key: string, value: unknown) { store.set(key, value); }, async addAll() { throw new Error('network failure'); } };
      },
    };
    const html = '<script src="/local-transcriber/assets/new.js"></script>';
    const response = { ok: true, clone: () => ({ text: async () => html }) };
    const self = { registration: { scope: 'https://example.test/local-transcriber/' }, addEventListener: (type: string, cb: any) => { handlers[type] = cb; }, skipWaiting: async () => {} };
    runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, caches, fetch: async () => response, URL });
    let installation!: Promise<unknown>;
    handlers.install({ waitUntil: (promise: Promise<unknown>) => { installation = promise; } });
    await expect(installation).rejects.toThrow('network failure');
    expect(old.get('https://example.test/local-transcriber/index.html')).toBe('old shell');
  });
});
