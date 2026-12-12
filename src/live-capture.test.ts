import { describe, expect, it } from 'vitest';
import { createLiveBatcher } from './live-capture';

describe('live PCM capture batching', () => {
  it('covers every sample exactly once across callbacks and final flush', () => {
    const batcher = createLiveBatcher(4, 1);
    const segments = [...batcher.push(Float32Array.of(0, 1, 2)), ...batcher.push(Float32Array.of(3, 4, 5)), ...batcher.finish()];
    expect(segments.map(s => [s.startSample, s.endSample, ...s.samples])).toEqual([[0, 4, 0, 1, 2, 3], [4, 6, 4, 5]]);
  });
});
