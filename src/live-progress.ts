import { formatElapsed } from './process-progress';

export type LiveSessionProgress = {
  current: { startSeconds: number; endSeconds: number } | null;
  queuedSegments: number;
  pendingSegments: number;
  processedThroughSeconds: number;
  failedSegments: number;
  droppedSegments: number;
};

export const emptyLiveProgress = (): LiveSessionProgress => ({
  current: null,
  queuedSegments: 0,
  pendingSegments: 0,
  processedThroughSeconds: 0,
  failedSegments: 0,
  droppedSegments: 0,
});

export function liveProgressTitle(progress: LiveSessionProgress): string {
  if (progress.current) {
    return `Распознаём фрагмент ${formatElapsed(progress.current.startSeconds)}–${formatElapsed(progress.current.endSeconds)}`;
  }
  return progress.pendingSegments ? `В очереди ${progress.pendingSegments} фрагм.` : 'Собираем следующий 10-секундный фрагмент';
}

export function liveProgressDetail(progress: LiveSessionProgress, elapsedSeconds: number): string {
  const lag = Math.max(0, elapsedSeconds - progress.processedThroughSeconds);
  const issues = [
    progress.failedSegments ? `ошибки фрагментов: ${progress.failedSegments}` : '',
    progress.droppedSegments ? `пропущено фрагментов: ${progress.droppedSegments}` : '',
  ].filter(Boolean).join('; ');
  return `Обработано до ${formatElapsed(progress.processedThroughSeconds)} из ${formatElapsed(elapsedSeconds)}; отставание ≈ ${formatElapsed(lag)}; в очереди: ${progress.queuedSegments}${issues ? `; ${issues}` : ''}.`;
}
