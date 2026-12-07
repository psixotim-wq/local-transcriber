/** Speaker diarization is not implemented: Whisper timestamps do not identify voices.
 * A browser-compatible diarization model and validated speaker-to-word alignment are
 * required before returning speaker labels. Null means unknown, not a single speaker.
 */
export type TranscriptSegment = { text: string; start: number; end: number; speaker: null };
export type TranscriptionResult = { text: string; segments: TranscriptSegment[]; diarization: 'unavailable' };
export type TranscriptionProgress =
  | { phase: 'loading'; detail: unknown }
  | { phase: 'transcribing'; progress: number };
export type TranscriptionOptions = {
  model?: string;
  onProgress?: (progress: TranscriptionProgress) => void;
  signal?: AbortSignal;
  /** Point to locally served ONNX Runtime WASM assets for reliable offline use. */
  wasmPaths?: string;
  /** Disable Hugging Face downloads; requires all model files in cache or localModelPath. */
  offline?: boolean;
  localModelPath?: string;
};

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

/** Runs inference in a dedicated worker. Abort terminates inference and releases the worker. */
export async function transcribe(file: Blob, options: TranscriptionOptions = {}): Promise<TranscriptionResult> {
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const audio = await decodeAudio(file);
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./transcription.worker.ts', import.meta.url), { type: 'module' });
    let settled = false;
    const finish = (error?: unknown, result?: TranscriptionResult) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', abort);
      worker.terminate();
      if (error) reject(error); else resolve(result!);
    };
    const abort = () => finish(new DOMException('Aborted', 'AbortError'));
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) { abort(); return; }
    worker.onerror = (event) => finish(new Error(event.message || 'Transcription worker failed'));
    worker.onmessageerror = () => finish(new Error('Invalid response from transcription worker'));
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') {
        try { options.onProgress?.(data.progress); } catch { /* UI callback must not strand the worker. */ }
      } else if (data.type === 'result') finish(undefined, data.result);
      else if (data.type === 'error') finish(new Error(data.message));
    };
    try {
      worker.postMessage({ audio, model: options.model, wasmPaths: options.wasmPaths, offline: options.offline, localModelPath: options.localModelPath }, [audio.buffer]);
    } catch (error) { finish(error); }
  });
}
