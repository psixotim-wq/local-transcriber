import { describe, expect, it } from 'vitest';
import { recordingAudioStatus } from './recording-audio-status';

const empty = { audio: new Blob(), incomplete: false };
it('does not label audio deleted while capturing or finalizing', () => {
  expect(recordingAudioStatus(empty, true, false)).toMatch(/продолжается/);
  expect(recordingAudioStatus(empty, false, true)).toMatch(/проверяем/);
});
it('distinguishes recoverable incomplete audio from deleted audio', () => {
  expect(recordingAudioStatus({ audio: new Blob(['chunk']), incomplete: true }, false, false)).toMatch(/частичное аудио/);
  expect(recordingAudioStatus({ audio: new Blob(), incomplete: true }, false, false)).toMatch(/не завершена/);
  expect(recordingAudioStatus(empty, false, false)).toBe('Аудио удалено');
  expect(recordingAudioStatus({ audio: new Blob(['audio']), incomplete: false }, false, false)).toBeNull();
});
