import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('groups project, backup, project-file, and recording-list controls into concise disclosures', () => {
  const app = readFileSync('src/App.tsx', 'utf8');

  expect(app.match(/className="tool-disclosure/g)?.length).toBeGreaterThanOrEqual(4);
  expect(app).toContain('<summary>Локальные проекты</summary>');
  expect(app).toContain('<summary>Резервная копия</summary>');
  expect(app).toContain('<summary>Файлы проекта</summary>');
  expect(app).toContain('<summary>Мои записи');
});

it('puts recording and status first and exposes compact settings and saving dialogs', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  const css = readFileSync('src/dark-theme.css', 'utf8');
  const launchers = app.indexOf('<div className="drawer-launchers"');
  const capture = app.indexOf('<section className="capture">');
  const dock = app.indexOf('<section className="recording-dock"');
  const liveStatus = app.indexOf('<section className="editor live-panel"');

  expect(launchers).toBeGreaterThanOrEqual(0);
  expect(app.slice(launchers, capture)).toContain('Настройки');
  expect(app.slice(launchers, capture)).toContain('Сохранение');
  expect(app).toContain('aria-controls="tool-drawer"');
  expect(app).toContain('className="tool-dialog"');
  expect(capture).toBeGreaterThan(launchers);
  expect(dock).toBeGreaterThan(capture);
  expect(liveStatus).toBeGreaterThan(dock);
  expect(app).toContain("data-capture-state={finishing ? 'finishing' : recording ? 'recording' : 'idle'}");
  expect(css).toContain('.drawer-launchers');
  expect(css).toContain('.tool-dialog::backdrop');
  expect(css).toContain('.utility-actions{display:flex');
  expect(css).toContain('min-height:44px');
  expect(app).toContain('className="workspace-logo"');
  expect(css).toContain('main[data-capture-state="finishing"]>.capture');
  expect(css).toContain('env(safe-area-inset-top');
  expect(css).toContain('.live-panel{position:static;');
});

it('drives the microphone halo from the existing RMS monitor and input stream', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  const monitor = app.slice(app.indexOf('function MicrophoneMonitor'), app.indexOf('export default function App'));
  const css = readFileSync('src/dark-theme.css', 'utf8');

  expect(monitor).toContain('source = context.createMediaStreamSource(input)');
  expect(monitor).toContain('className="mic-visual"');
  expect(monitor).toContain('style={{ opacity: state === \'sound\'');
  expect(monitor).toContain('aria-valuenow={level}');
  expect(monitor).not.toContain('getUserMedia');
  expect(css).toContain('.mic-ring');
  expect(css).toContain('prefers-reduced-motion');
});

it('closes modal drawers on Escape and returns focus to the launcher', () => {
  const app = readFileSync('src/App.tsx', 'utf8');

  expect(app).toContain("onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); closeToolDrawer(); } }}");
  expect(app).toContain('const closeToolDrawer = () => {');
  expect(app).toContain('if (trigger?.isConnected) trigger.focus();');
});

it('places save/export controls before transcript and retains split and speaker tools', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  const toolbar=app.indexOf('className="actions transcript-save-actions"');
  const mapping=app.indexOf('draft.segments.map((seg, i)');
  expect(toolbar).toBeGreaterThan(app.indexOf('className="transcripthead"'));
  expect(toolbar).toBeLessThan(mapping);
  expect(app.slice(toolbar,mapping)).toContain('Сохранить правки в браузере');
  expect(app.slice(toolbar,mapping)).toContain('Экспорт текста');
  expect(app).toContain('Разделить по курсору');
  expect(app).toContain('list="speaker-names"');
  expect(app).toContain('diarize: autoSpeakers');
});