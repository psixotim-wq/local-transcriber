import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LiveRecognitionStatus } from './LiveRecognitionStatus';
import type { LiveSessionProgress } from './live-progress';

const progress: LiveSessionProgress = {
  current: { startSeconds: 10, endSeconds: 20 },
  queuedSegments: 2,
  pendingSegments: 3,
  processedThroughSeconds: 10,
  failedSegments: 0,
  droppedSegments: 0,
};

describe('LiveRecognitionStatus', () => {
  it('announces the active range and shows queue lag without a misleading percentage', () => {
    const html = renderToStaticMarkup(<LiveRecognitionStatus progress={progress} elapsedSeconds={52} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Распознаём фрагмент 00:10–00:20');
    expect(html).toContain('Обработано до 00:10 из 00:52; отставание ≈ 00:42; в очереди: 2.');
    expect(html).not.toContain('%');
  });
});
