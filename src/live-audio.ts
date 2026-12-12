export interface LiveAudioOptions {
  sampleRate: number;
  segmentSamples: number;
  overlapSamples: number;
}
export interface LiveAudioSegment {
  samples: Float32Array;
  sampleRate: number;
  startSample: number;
  endSample: number;
}

/** Collect mono Float32 PCM at the AudioContext sample rate, not encoded WebM chunks. */
export class LiveAudioBatcher {
  private readonly sampleRate: number;
  private readonly segmentSamples: number;
  private readonly overlapSamples: number;
  private pending = new Float32Array(0);
  private start = 0;
  private ended = false;
  private hasNewSamples = false;

  constructor(options: LiveAudioOptions) {
    const { sampleRate, segmentSamples, overlapSamples } = options;
    if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0 ||
        !Number.isSafeInteger(segmentSamples) || segmentSamples <= 0 ||
        !Number.isSafeInteger(overlapSamples) || overlapSamples < 0 || overlapSamples >= segmentSamples) {
      throw new RangeError('Invalid PCM sample rate, segment size, or overlap');
    }
    this.sampleRate = sampleRate;
    this.segmentSamples = segmentSamples;
    this.overlapSamples = overlapSamples;
  }

  push(input: Float32Array): LiveAudioSegment[] {
    if (this.ended) throw new Error('Batcher is finished');
    if (!(input instanceof Float32Array)) throw new TypeError('Expected mono Float32 PCM');
    if (!Number.isSafeInteger(this.start + this.pending.length + input.length)) throw new RangeError('Sample position exceeds safe integer range');
    if (!input.length) return [];
    const merged = new Float32Array(this.pending.length + input.length);
    merged.set(this.pending); merged.set(input, this.pending.length);
    this.pending = merged;
    this.hasNewSamples = true;
    const result: LiveAudioSegment[] = [];
    while (this.pending.length >= this.segmentSamples) {
      result.push(this.segment(this.segmentSamples));
      const advance = this.segmentSamples - this.overlapSamples;
      this.pending = this.pending.slice(advance);
      this.start += advance;
      this.hasNewSamples = this.pending.length > this.overlapSamples;
    }
    return result;
  }

  finish(): LiveAudioSegment[] {
    if (this.ended) return [];
    this.ended = true;
    const result = this.hasNewSamples ? [this.segment(this.pending.length)] : [];
    this.pending = new Float32Array(0);
    return result;
  }

  private segment(length: number): LiveAudioSegment {
    return { samples: this.pending.slice(0, length), sampleRate: this.sampleRate,
      startSample: this.start, endSample: this.start + length };
  }
}
