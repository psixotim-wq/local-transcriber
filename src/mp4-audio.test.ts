import { describe, expect, it } from 'vitest';
import type { Sample } from 'mp4box';
import { isMp4Audio, sampleWindows, MAX_WINDOW_SECONDS } from './mp4-audio';
function sample(offset: number, duration=1024, size=200): Sample {
  return { offset, size, duration, timescale: 44100 } as Sample;
}
describe('bounded MP4 input', () => {
  it('recognizes MP4 by container signature independent of MIME', async () => {
    expect(await isMp4Audio(new Blob([new Uint8Array([0,0,0,24,102,116,121,112,77,52,65,32])]))).toBe(true);
    expect(await isMp4Audio(new Blob(['not an mp4']))).toBe(false);
  });
  it('partitions a three-hour AAC recording without missing samples', () => {
    const count = Math.ceil(10693 * 44100 / 1024);
    const samples = Array.from({ length: count }, (_, i) => sample(i * 200));
    const windows = sampleWindows(samples, count * 200);
    expect(windows[0].start).toBe(0);
    expect(windows.at(-1)?.end).toBe(count);
    for (let i=0; i<windows.length; i++) {
      const w=windows[i];
      expect((w.end-w.start)*1024/44100).toBeLessThanOrEqual(MAX_WINDOW_SECONDS);
      expect(w.to-w.from).toBeLessThanOrEqual(8*1024*1024);
      if(i) expect(w.start).toBe(windows[i-1].end);
    }
  });
  it('splits interleaved offsets without reading a huge blob', () => {
    const windows=sampleWindows([sample(0),sample(9000000)],9000200);
    expect(windows.map(w=>w.end-w.start)).toEqual([1,1]);
  });
  it('rejects corrupt sample offsets and sizes', () => {
    expect(()=>sampleWindows([sample(950)],1000)).toThrow('индекс');
    expect(()=>sampleWindows([sample(-1)],1000)).toThrow('индекс');
  });
});