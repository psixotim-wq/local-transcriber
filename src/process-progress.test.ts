import { describe, expect, it } from 'vitest';
import { progressRatio, progressViewForModel } from './process-progress';

describe('process progress presentation', () => {
  it('shows a real fraction only when a download total is known', () => {
    const known = progressViewForModel({ phase: 'downloading', loaded: 50, total: 100 }, 'GigaAM');
    const unknown = progressViewForModel({ phase: 'downloading', loaded: 50 }, 'GigaAM');

    expect(progressRatio(known)).toBe(0.5);
    expect(progressRatio(unknown)).toBeUndefined();
  });

  it('keeps transcription progress bounded and rejects non-finite values', () => {
    expect(progressRatio(progressViewForModel({ phase: 'transcribing', progress: 1.4 }, 'GigaAM'))).toBe(1);
    expect(progressRatio(progressViewForModel({ phase: 'transcribing', progress: -0.4 }, 'GigaAM'))).toBe(0);
    expect(progressRatio(progressViewForModel({ phase: 'transcribing', progress: Number.NaN }, 'GigaAM'))).toBeUndefined();
  });

  it('uses stage-specific labels without claiming a percentage for unknown model download size', () => {
    const checking = progressViewForModel({ phase: 'checking', detail: 'Проверяем кэш' }, 'GigaAM');
    const downloading = progressViewForModel({ phase: 'downloading', loaded: 5242880 }, 'GigaAM');
    const transcribing = progressViewForModel({ phase: 'transcribing', progress: 0.25 }, 'GigaAM');

    expect(checking.title).toMatch(/провер/i);
    expect(downloading.title).toMatch(/загружа/i);
    expect(downloading.detail).toMatch(/5 МБ/);
    expect(downloading.detail).not.toMatch(/%/);
    expect(transcribing.title).toMatch(/распозна/i);
    expect(progressRatio(transcribing)).toBe(0.25);
  });
});
