import type { Recording } from './storage';

export function recordingAudioStatus(recording: Pick<Recording, 'audio' | 'incomplete'>, capturing: boolean, finalizing: boolean): string | null {
  if (capturing) return 'Запись аудио продолжается…';
  if (finalizing) return 'Сохраняем и проверяем аудио…';
  if (recording.incomplete) return recording.audio.size ? 'Доступно частичное аудио; запись не завершена.' : 'Запись не завершена; проверьте доступные фрагменты восстановления.';
  return recording.audio.size ? null : 'Аудио удалено';
}
