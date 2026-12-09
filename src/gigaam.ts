import { configureOrtWeb, createAsrModel } from './vendor/onnx-asr-web/asr-model';
import vocab from './gigaam-v3-vocab.txt?raw';
import wasmUrl from '../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url';
import mjsUrl from '../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url';
import type { TranscriptionProgress, TranscriptionResult } from './transcription';

const modelUrl = 'https://huggingface.co/istupakov/gigaam-v3-onnx/resolve/322c3b2/v3_ctc.int8.onnx';

export async function transcribeGigaam(audio: Float32Array, offline: boolean, progress: (p: TranscriptionProgress) => void): Promise<TranscriptionResult> {
  progress({ phase: 'loading', detail: 'GigaAM v3 CTC' });
  let cache: Cache | undefined;
  try { cache = await caches.open('gigaam-v3-model-v1'); } catch { /* Cache API is optional. */ }
  let response = await cache?.match(modelUrl);
  if (!response) {
    if (offline) throw new Error('GigaAM отсутствует в кэше браузера');
    response = await fetch(modelUrl);
    if (!response.ok) throw new Error(`Ошибка загрузки GigaAM: HTTP ${response.status}`);
    try { await cache?.put(modelUrl, response.clone()); } catch { /* Continue if quota is exceeded. */ }
  }
  const blobUrl = URL.createObjectURL(await response.blob());
  try {
    configureOrtWeb({ numThreads: 1, wasmPaths: { wasm: wasmUrl, mjs: mjsUrl } });
    const model = await createAsrModel({ modelType: 'gigaam', decoderKind: 'ctc', config: { model_type: 'gigaam', version: 'v3', features_size: 64, subsampling_factor: 4, max_tokens_per_step: 3 }, encoderModel: blobUrl, vocabularyText: vocab, sessionOptions: { executionProviders: ['wasm'] } });
    const segments: TranscriptionResult['segments'] = [];
    const size = 25 * 16000;
    for (let offset = 0; offset < audio.length; offset += size) {
      const slice = audio.subarray(offset, Math.min(offset + size, audio.length));
      const result = await model.transcribeSamples(slice, 16000);
      if (result.text.trim()) segments.push({ text: result.text.trim(), start: offset / 16000, end: (offset + slice.length) / 16000, speaker: null });
      progress({ phase: 'transcribing', progress: (offset + slice.length) / audio.length });
    }
    return { text: segments.map(s => s.text).join(' '), segments, diarization: 'unavailable' };
  } finally { URL.revokeObjectURL(blobUrl); }
}
