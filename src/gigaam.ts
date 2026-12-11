import { configureOrtWeb, createAsrModel } from './vendor/onnx-asr-web/asr-model';
import vocab from './gigaam-v3-vocab.txt?raw';
import wasmUrl from '../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url';
import mjsUrl from '../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url';
import type { TranscriptionProgress, TranscriptionResult } from './transcription';

const modelUrl = 'https://huggingface.co/istupakov/gigaam-v3-onnx/resolve/322c3b2/v3_ctc.int8.onnx';

async function readModelResponse(response: Response, progress: (p: TranscriptionProgress) => void): Promise<Blob> {
  const total = Number(response.headers.get('content-length')) || undefined;
  if (!response.body) {
    const blob = await response.blob();
    progress({ phase: 'downloading', loaded: blob.size, total: total || blob.size });
    return blob;
  }
  const reader = response.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const copy = new Uint8Array(value.byteLength);
    copy.set(value);
    chunks.push(copy.buffer);
    loaded += value.byteLength;
    progress(total ? { phase: 'downloading', loaded, total } : { phase: 'downloading', loaded });
  }
  return new Blob(chunks, { type: response.headers.get('content-type') || 'application/octet-stream' });
}

export async function loadGigaam(offline: boolean, progress: (p: TranscriptionProgress) => void) {
  progress({ phase: 'checking', detail: 'Проверяем, сохранена ли модель на устройстве' });
  let cache: Cache | undefined;
  try { cache = await caches.open('gigaam-v3-model-v1'); } catch { /* Cache API is optional. */ }
  let response = await cache?.match(modelUrl);
  if (!response) {
    if (offline) throw new Error('GigaAM отсутствует в кэше браузера');
    progress({ phase: 'downloading', loaded: 0 });
    response = await fetch(modelUrl);
    if (!response.ok) throw new Error(`Ошибка загрузки GigaAM: HTTP ${response.status}`);
    const cacheWrite = cache?.put(modelUrl, response.clone()).catch(() => undefined);
    const modelBlob = await readModelResponse(response, progress);
    await cacheWrite;
    response = new Response(modelBlob, { headers: { 'content-type': 'application/octet-stream' } });
  } else {
    progress({ phase: 'initializing', detail: 'Модель найдена в кэше; подготавливаем её' });
  }
  const blobUrl = URL.createObjectURL(await response.blob());
  try {
    progress({ phase: 'initializing', detail: 'Запускаем GigaAM на устройстве' });
    configureOrtWeb({ numThreads: 1, wasmPaths: { wasm: wasmUrl, mjs: mjsUrl } });
    const model = await createAsrModel({ modelType: 'gigaam', decoderKind: 'ctc', config: { model_type: 'gigaam', version: 'v3', features_size: 64, subsampling_factor: 4, max_tokens_per_step: 3 }, encoderModel: blobUrl, vocabularyText: vocab, sessionOptions: { executionProviders: ['wasm'] } });
    URL.revokeObjectURL(blobUrl);
    return {
      async transcribe(audio: Float32Array, onProgress: (p: TranscriptionProgress) => void): Promise<TranscriptionResult> {
        const segments: TranscriptionResult['segments'] = [];
        const size = 25 * 16000;
        const count = Math.ceil(audio.length / size);
        onProgress({ phase: 'transcribing', progress: 0 });
        for (let offset = 0; offset < audio.length; offset += size) {
          const slice = audio.subarray(offset, Math.min(offset + size, audio.length));
          const result = await model.transcribeSamples(slice, 16000);
          if (result.text.trim()) segments.push({ text: result.text.trim(), start: offset / 16000, end: (offset + slice.length) / 16000, speaker: null });
          onProgress({ phase: 'transcribing', progress: Math.min(1, (Math.floor(offset / size) + 1) / count) });
        }
        return { text: segments.map(s => s.text).join(' '), segments, diarization: 'unavailable' };
      },
    };
  } catch (error) {
    URL.revokeObjectURL(blobUrl);
    throw error;
  }
}
