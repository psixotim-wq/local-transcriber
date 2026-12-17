import { describe, expect, it } from 'vitest';
import { liveProgressDetail, liveProgressTitle, type LiveSessionProgress } from './live-progress';

const idle: LiveSessionProgress = {
  current: null, queuedSegments: 0, pendingSegments: 0,
  processedThroughSeconds: 0, failedSegments: 0, droppedSegments: 0,
};

describe('live recognition progress', () => {
  it('shows the exact audio interval being processed without a fake percent', () => {
    const progress = { ...idle, current: { startSeconds: 10, endSeconds: 20 }, queuedSegments: 2, pendingSegments: 3, processedThroughSeconds: 10 };
    expect(liveProgressTitle(progress)).toBe('Распознаём фрагмент 00:10–00:20');
    expect(liveProgressDetail(progress, 52)).toBe('Обработано до 00:10 из 00:52; отставание ≈ 00:42; в очереди: 2.');
  });

  it('reports queued work and failures/dropped fragments when no batch is active', () => {
    const progress = { ...idle, pendingSegments: 2, queuedSegments: 2, processedThroughSeconds: 10, failedSegments: 1, droppedSegments: 1 };
    expect(liveProgressTitle(progress)).toBe('В очереди 2 фрагм.');
    expect(liveProgressDetail(progress, 42)).toBe('Обработано до 00:10 из 00:42; отставание ≈ 00:32; в очереди: 2; ошибки фрагментов: 1; пропущено фрагментов: 1.');
  });

  it('says the next ten-second batch is being collected before one is queued', () => {
    expect(liveProgressTitle(idle)).toBe('Собираем следующий 10-секундный фрагмент');
  });
});
