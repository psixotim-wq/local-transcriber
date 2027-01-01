import { decodeMp4Windows, isMp4Audio, LONG_AUDIO_SECONDS, readMp4Index, type AudioIndex } from './mp4-audio';
import { DEFAULT_MODEL, type ModelChoice } from './model-choice';
import { TranscriptionClient, type TranscriptionProgress, type TranscriptionResult } from './transcription-client';
export type { TranscriptionProgress, TranscriptionResult } from './transcription-client';
export type TranscriptionOptions = {
  model?: string;
  onProgress?: (progress: TranscriptionProgress) => void;
  signal?: AbortSignal;
  /** Skip slow optional speaker diarization for incremental live chunks. */
  diarize?: boolean;
  speakerSession?: string;
  /** Point to locally served ONNX Runtime WASM assets for reliable offline use. */
  wasmPaths?: string;
  /** Disable Hugging Face downloads; requires all model files in cache or localModelPath. */
  offline?: boolean;
  localModelPath?: string;
};

const client = new TranscriptionClient(() => new Worker(new URL('./transcription.worker.ts', import.meta.url), { type: 'module' }));

/** Decode in the browser and resample/downmix to Whisper's 16 kHz mono format. */
async function decodeAudio(file: Blob): Promise<Float32Array> {
  if (!file.size) throw new Error('Audio file is empty');
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    if (!decoded.length || !decoded.duration) throw new Error('Audio contains no samples');
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0).slice();
  } finally {
    await context.close();
  }
}

/** Load model assets and initialize the selected runtime before recording starts. */
export function initializeTranscriber(model: ModelChoice = DEFAULT_MODEL, onProgress?: (progress: TranscriptionProgress) => void): Promise<void> {
  return client.initialize(model, onProgress);
}

/** Resample captured mono PCM to the 16 kHz format expected by the worker. */
export async function transcribePcm(samples: Float32Array, sampleRate: number, options: TranscriptionOptions = {}): Promise<TranscriptionResult> {
  if (!samples.length || !Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('Invalid PCM audio');
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  await client.initialize(options.model ?? DEFAULT_MODEL, options.onProgress);
  let audio: Float32Array = samples;
  if (sampleRate !== 16000) {
    const offline = new OfflineAudioContext(1, Math.ceil(samples.length * 16000 / sampleRate), 16000);
    const buffer = offline.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const source = offline.createBufferSource();
    source.buffer = buffer; source.connect(offline.destination); source.start();
    audio = (await offline.startRendering()).getChannelData(0).slice();
  }
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return client.transcribe(audio, options);
}

/** Decode audio and reuse the initialized model runtime in a persistent worker. */
export async function transcribe(file: Blob, options: TranscriptionOptions = {}): Promise<TranscriptionResult> {
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const model = options.model ?? DEFAULT_MODEL;
  await client.initialize(model, options.onProgress);
  const mp4 = await isMp4Audio(file);
  let index: AudioIndex | undefined;
  if (mp4) {
    options.onProgress?.({ phase: 'initializing', detail: 'Проверяем формат и длительность аудио' });
    try { index = await readMp4Index(file, options.signal); }
    catch (error) {
      if (options.signal?.aborted || file.size > 16 * 1024 * 1024) throw error;
      // Existing decoder remains available for short non-AAC or fragmented recordings.
    }
  }
  if (index && index.duration > LONG_AUDIO_SECONDS) return transcribeMp4(file, index, options);
  let audio: Float32Array;
  try { audio = await decodeAudio(file); }
  catch (error) {
    if (options.signal?.aborted || !index) throw error;
    return transcribeMp4(file, index, options);
  }
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return client.transcribe(audio, options);
}

/** For long AAC/M4A, never allocate all decoded PCM or pass it all to the model. */
async function transcribeMp4(file: Blob, index: AudioIndex, options: TranscriptionOptions): Promise<TranscriptionResult> {
  const segments: TranscriptionResult['segments'] = [];
  const texts: string[] = [];
  let offset = 0, completed = 0, labeled = false;
  const speakerSession = options.diarize ? crypto.randomUUID() : undefined;
  try {
  for await (const window of decodeMp4Windows(file, index, options.signal)) {
    const duration = window.samples.length / window.sampleRate;
    const result = await transcribePcm(window.samples, window.sampleRate, {
      ...options, diarize: Boolean(speakerSession), speakerSession,
      onProgress: p => {
        if (p.phase === 'transcribing') options.onProgress?.({ phase: 'transcribing', progress: completed + (window.progress - completed) * p.progress });
        else options.onProgress?.(p);
      },
    });
    for (const segment of result.segments) segments.push({ ...segment, start: offset + segment.start, end: offset + segment.end, speaker: segment.speaker });
    if (result.diarization === 'available') labeled = true;
    if (result.text.trim()) texts.push(result.text.trim());
    offset += duration; completed = window.progress;
    options.onProgress?.({ phase: 'transcribing', progress: completed });
  }
  if (!offset) throw new Error('Не удалось декодировать аудио');
  return { text: texts.join(' '), segments, diarization: labeled ? 'available' : 'unavailable' };
  } finally { if(speakerSession) client.endSpeakerSession(speakerSession); }
}
