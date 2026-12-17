import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps transcript cards in the dark theme with a readable speaker label', () => {
  const css = readFileSync('src/dark-theme.css', 'utf8');
  expect(css).toMatch(/\.segment\{[^}]*background:var\(--panel-2\)/);
  expect(css).toMatch(/\.segmentmeta label\{[^}]*color:#7fe2d9/);
  expect(css).toMatch(/\.segmentmeta input\{[^}]*min-width:160px/);
  expect(css).toContain('@media(prefers-reduced-motion:reduce)');
});

it('wraps project controls inside the fixed-width sidebar', () => {
  const css = readFileSync('src/dark-theme.css', 'utf8');
  expect(css).toContain('.layout{grid-template-columns:minmax(0,265px) minmax(0,1fr)}');
  expect(css).toContain('.sidebar>*{min-width:0;max-width:100%}');
  expect(css).toContain('.project-tools{min-width:0;width:100%}');
  expect(css).toContain('.project-tools label,.project-tools input,.project-tools select,.project-tools button,.project-tools .button{min-width:0;max-width:100%}');
  expect(css).toContain('.project-tools button,.project-tools .button{white-space:normal;text-align:center;line-height:1.35;overflow-wrap:anywhere}');
});

it('styles live recognition status and numbered speakers distinctly', () => {
  const css = readFileSync('src/dark-theme.css', 'utf8');
  expect(css).toContain('.live-recognition{');
  expect(css).toContain('.live-recognition-title{');
  expect(css).toContain('.live-recognition-detail{');
  expect(css).toContain('.live-speaker{');
});
