import type { TranscriptionProgress } from './transcription-client';

export type ProcessPhase =
  | 'checking'
  | 'downloading'
  | 'initializing'
  | 'transcribing'
  | 'saving'
  | 'recording'
  | 'ready'
  | 'done'
  | 'attention'
  | 'error';

export type ProcessProgressView = {
  phase: ProcessPhase;
  title: string;
  detail?: string;
  loadedBytes?: number;
  totalBytes?: number;
  ratio?: number;
  elapsedSeconds?: number;
};

const finiteNonnegative = (value: number) => Number.isFinite(value) ? Math.max(0, value) : undefined;
const clampRatio = (value: number) => Math.min(1, Math.max(0, value));
const mebibytes = (bytes: number) => `${Math.round(bytes / 1048576)} МБ`;

export function progressViewForModel(progress: TranscriptionProgress, modelLabel: string): ProcessProgressView {
  switch (progress.phase) {
    case 'checking':
      return { phase: 'checking', title: `Проверяем ${modelLabel}`, detail: progress.detail };
    case 'downloading': {
      const loadedBytes = finiteNonnegative(progress.loaded) ?? 0;
      const totalBytes = progress.total !== undefined && Number.isFinite(progress.total) && progress.total > 0
        ? progress.total
        : undefined;
      return {
        phase: 'downloading',
        title: `Загружаем ${modelLabel}`,
        loadedBytes,
        totalBytes,
        detail: totalBytes
          ? `Получено ${mebibytes(loadedBytes)} из ${mebibytes(totalBytes)}`
          : `Получено ${mebibytes(loadedBytes)} · полный размер не сообщён`,
      };
    }
    case 'initializing':
      return { phase: 'initializing', title: `Запускаем ${modelLabel}`, detail: progress.detail };
    case 'transcribing':
      return { phase: 'transcribing', title: 'Распознаём аудио', ratio: progress.progress };
  }
}

/** Returns a ratio only when the operation exposes an honest measurable total. */
export function progressRatio(progress: ProcessProgressView): number | undefined {
  if (progress.phase === 'ready' || progress.phase === 'done') return 1;
  if (progress.phase === 'downloading') {
    if (progress.totalBytes === undefined || progress.totalBytes <= 0) return undefined;
    const loaded = finiteNonnegative(progress.loadedBytes ?? 0);
    return loaded === undefined ? undefined : clampRatio(loaded / progress.totalBytes);
  }
  if (progress.phase === 'transcribing') {
    return typeof progress.ratio === 'number' && Number.isFinite(progress.ratio)
      ? clampRatio(progress.ratio)
      : undefined;
  }
  return undefined;
}

export function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const minutes = Math.floor(safe / 60);
  return `${String(minutes).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}
