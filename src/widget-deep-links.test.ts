import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
it('widget links open recording and saved records without requesting microphone', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  const hook = app.slice(app.indexOf('// Deep links from the separate Android launcher widget'), app.indexOf('const [projectDirectory'));
  expect(hook).toContain("hash !== '#recordings' && hash !== '#record'");
  expect(hook).toContain("openToolDrawer('saves', trigger)");
  expect(hook).toContain("details.open = true");
  expect(hook).toContain("scrollIntoView");
  expect(hook).toContain("replaceState");
  expect(hook).not.toContain('getUserMedia');
  expect(hook).not.toContain('void start()');
  expect(app).toContain('id="saves-launcher"');
});