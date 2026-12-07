import { env, pipeline } from '@huggingface/transformers';
import type { TranscriptionResult } from './transcription';

type Request = { audio: Float32Array; model?: string; wasmPaths?: string; offline?: boolean; localModelPath?: string };

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (!(data.audio instanceof Float32Array) || !data.audio.length) throw new Error('Audio contains no samples');
    if (data.localModelPath) {
      env.allowLocalModels = true;
      env.localModelPath = data.localModelPath;
    }
    if (data.offline) env.allowRemoteModels = false;
    if (data.wasmPaths) {
      if (!env.backends.onnx.wasm) throw new Error('ONNX WASM backend is unavailable');
      env.backends.onnx.wasm.wasmPaths = data.wasmPaths;
    }
    const asr = await pipeline('automatic-speech-recognition', data.model || 'Xenova/whisper-small', {
      device: 'wasm',
      progress_callback: (detail: unknown) => self.postMessage({ type: 'progress', progress: { phase: 'loading', detail } }),
    });
    const size = 25 * 16000;
    const segments: TranscriptionResult['segments'] = [];
    const texts: string[] = [];
    for (let offset = 0; offset < data.audio.length; offset += size) {
      const slice = data.audio.subarray(offset, Math.min(offset + size, data.audio.length));
      const output = await asr(slice, { language: 'russian', task: 'transcribe', return_timestamps: true });
      const result = output as unknown as { text: string; chunks?: Array<{ text: string; timestamp: [number | null, number | null] }> };
      const start = offset / 16000;
      const duration = slice.length / 16000;
      texts.push(result.text.trim());
      if (result.chunks?.length) {
        for (const chunk of result.chunks) {
          const from = chunk.timestamp[0] ?? 0;
          const to = chunk.timestamp[1] ?? duration;
          segments.push({ text: chunk.text.trim(), start: start + Math.max(0, Math.min(from, duration)), end: start + Math.max(0, Math.min(to, duration)), speaker: null });
        }
      } else if (result.text.trim()) {
        segments.push({ text: result.text.trim(), start, end: start + duration, speaker: null });
      }
      self.postMessage({ type: 'progress', progress: { phase: 'transcribing', progress: Math.min(1, (offset + slice.length) / data.audio.length) } });
    }
    const result: TranscriptionResult = { text: texts.filter(Boolean).join(' '), segments, diarization: 'unavailable' };
    self.postMessage({ type: 'result', result });
  } catch (error) {
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
