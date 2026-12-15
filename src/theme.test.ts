import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps transcript cards in the dark theme with a readable speaker label', () => {
  const css = readFileSync('src/dark-theme.css', 'utf8');
  expect(css).toMatch(/\.segment\{[^}]*background:var\(--panel-2\)/);
  expect(css).toMatch(/\.segmentmeta label\{[^}]*color:#7fe2d9/);
  expect(css).toMatch(/\.segmentmeta input\{[^}]*min-width:160px/);
  expect(css).toContain('@media(prefers-reduced-motion:reduce)');
});
