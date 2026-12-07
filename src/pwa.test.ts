import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

describe('GitHub Pages PWA paths', () => {
  it('uses the deployment base for app assets and service worker', () => {
    expect(readFileSync('vite.config.ts', 'utf8')).toMatch(/base:\s*['"]\/local-transcriber\//);
    expect(readFileSync('src/main.tsx', 'utf8')).toContain('import.meta.env.BASE_URL');
    const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
    expect(manifest.start_url).toBe('./');
    expect(manifest.scope).toBe('./');
    expect(manifest.icons[0].src).toBe('./icon.svg');
    expect(readFileSync('public/sw.js', 'utf8')).toContain('self.registration.scope');
  });
});
