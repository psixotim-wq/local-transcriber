import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps transcript cards in the dark theme with a readable speaker label', () => {
  const css = readFileSync('src/dark-theme.css', 'utf8');
  expect(css).toMatch(/\.segment\{[^}]*background:var\(--panel-2\)/);
  expect(css).toMatch(/\.segmentmeta label\{[^}]*color:#7fe2d9/);
  expect(css).toMatch(/\.segmentmeta input\{[^}]*min-width:160px/);
  expect(css).toContain('@media(prefers-reduced-motion:reduce)');
});

it('keeps project controls inside the responsive saving dialog', () => {
  const css = readFileSync('src/dark-theme.css', 'utf8');
  expect(css).toContain('.layout{display:block;min-height:100vh}');
  expect(css).toContain('.drawer-launchers{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))');
  expect(css).toContain('max-width:560px;margin:0 auto;');
  expect(css).toContain('.tool-dialog{box-sizing:border-box;position:fixed;');
  expect(css).toContain('overflow:auto;overflow-x:hidden;overscroll-behavior:contain');
  expect(css).toContain('.tool-dialog .sidebar{min-width:0;max-width:none;padding:0;position:static;height:auto;overflow:visible;border:0;background:transparent}');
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

it('keeps the empty-state heading readable on the dark canvas', () => {
  const css = readFileSync('src/dark-theme.css', 'utf8');
  expect(css).toContain('.blank h2{color:var(--text)}');
  expect(css).toContain('.blank p{color:var(--muted)}');
});
