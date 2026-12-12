import { LiveAudioBatcher, type LiveAudioSegment } from './live-audio';

// No overlap: avoids duplicated words without unreliable text-based deduplication.
export function createLiveBatcher(sampleRate: number, seconds = 10): LiveAudioBatcher {
  return new LiveAudioBatcher({ sampleRate, segmentSamples: sampleRate * seconds, overlapSamples: 0 });
}

/** One continuous Web Audio source; the independent MediaRecorder saves the original. */
export async function startLiveCapture(stream: MediaStream, emit: (segment: LiveAudioSegment) => void) {
  const context = new AudioContext();
  try {
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const silence = context.createGain();
    silence.gain.value = 0;
    const batcher = createLiveBatcher(context.sampleRate);
    processor.onaudioprocess = event => {
      for (const segment of batcher.push(event.inputBuffer.getChannelData(0))) emit(segment);
    };
    source.connect(processor); processor.connect(silence); silence.connect(context.destination);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        context.resume(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Не удалось запустить обработку звука вовремя')), 5000); }),
      ]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
    if (context.state !== 'running') throw new Error('AudioContext не запущен');
    let stopped = false;
    return async () => {
      if (stopped) return;
      stopped = true;
      processor.onaudioprocess = null;
      source.disconnect(); processor.disconnect(); silence.disconnect();
      for (const segment of batcher.finish()) emit(segment);
      await context.close();
    };
  } catch (error) {
    await context.close();
    throw error;
  }
}
