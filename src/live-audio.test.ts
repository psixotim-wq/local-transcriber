import { describe, expect, it } from 'vitest';
import { LiveAudioBatcher } from './live-audio';

describe('LiveAudioBatcher', () => {
  it('preserves samples across input boundaries with overlap and a final partial segment', () => {
    const b = new LiveAudioBatcher({ sampleRate: 4, segmentSamples: 4, overlapSamples: 1 });
    expect(b.push(new Float32Array([0, 1]))).toEqual([]);
    const segments = [...b.push(new Float32Array([2, 3, 4, 5, 6])), ...b.finish()];
    expect(segments.map(s => [s.startSample, s.endSample, Array.from(s.samples)])).toEqual([
      [0, 4, [0, 1, 2, 3]], [3, 7, [3, 4, 5, 6]],
    ]);
  });
  it('flushes only new audio, including a short final tail', () => {
    const b = new LiveAudioBatcher({ sampleRate: 48000, segmentSamples: 4, overlapSamples: 2 });
    expect(b.push(Float32Array.of(1, 2, 3, 4)).map(s => Array.from(s.samples))).toEqual([[1, 2, 3, 4]]);
    expect(b.push(Float32Array.of(5))).toEqual([]);
    const tail = b.finish();
    expect([tail[0].startSample, tail[0].endSample, Array.from(tail[0].samples)]).toEqual([2, 5, [3, 4, 5]]);
    expect(b.finish()).toEqual([]);
    expect(() => b.push(Float32Array.of(6))).toThrow();
  });
  it('does not emit overlap alone after an exact boundary', () => {
    const b = new LiveAudioBatcher({ sampleRate: 1, segmentSamples: 4, overlapSamples: 2 });
    b.push(Float32Array.of(1, 2, 3, 4));
    expect(b.finish()).toEqual([]);
  });
  it('copies reused input and produces independent output buffers', () => {
    const b = new LiveAudioBatcher({ sampleRate: 1, segmentSamples: 3, overlapSamples: 1 });
    const input = Float32Array.of(1, 2);
    b.push(input); input.fill(9);
    const first = b.push(Float32Array.of(3))[0];
    expect(Array.from(first.samples)).toEqual([1, 2, 3]);
    first.samples.fill(8);
    const next = b.push(Float32Array.of(4, 5))[0];
    expect(Array.from(next.samples)).toEqual([3, 4, 5]);
  });
  it('rejects invalid geometry and input after finish', () => {
    for (const options of [
      { sampleRate: 0, segmentSamples: 3, overlapSamples: 1 },
      { sampleRate: 1, segmentSamples: 3, overlapSamples: 3 },
      { sampleRate: 1, segmentSamples: 3, overlapSamples: -1 },
      { sampleRate: 1, segmentSamples: 1.5, overlapSamples: 0 },
    ]) expect(() => new LiveAudioBatcher(options)).toThrow(RangeError);
    const b = new LiveAudioBatcher({ sampleRate: 1, segmentSamples: 2, overlapSamples: 0 });
    expect(b.finish()).toEqual([]);
    expect(() => b.push(Float32Array.of(1))).toThrow();
  });
});
