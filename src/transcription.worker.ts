import { env, pipeline, AutoModel, AutoModelForAudioFrameClassification, AutoProcessor } from '@huggingface/transformers';
import { diarize, DEFAULT_DIARIZE_CONFIG } from '@yourdevice/engine';
import type { TranscriptionProgress, TranscriptionResult } from './transcription';

type Request =
  | { id: number; type: 'initialize'; model: string; wasmPaths?: string; offline?: boolean; localModelPath?: string }
  | { id: number; type: 'transcribe'; audio: Float32Array; diarize?: boolean };
type Runtime = { transcribe: (audio: Float32Array, progress: (p: TranscriptionProgress) => void, diarize?: boolean) => Promise<TranscriptionResult> };

let activeModel: string | null = null;
let runtime: Runtime | null = null;
let initialization: Promise<void> | null = null;
let queue = Promise.resolve();

const report = (id: number, progress: TranscriptionProgress) => self.postMessage({ id, type: 'progress', progress });

async function createRuntime(data: Extract<Request, { type: 'initialize' }>, id: number): Promise<Runtime> {
  report(id, { phase: 'checking', detail: 'Проверяем доступность модели' });
  if (data.model === 'gigaam-v3-ctc') {
    const { loadGigaam } = await import('./gigaam');
    return loadGigaam(data.offline ?? false, progress => report(id, progress));
  }
  if (data.localModelPath) {
    env.allowLocalModels = true;
    env.localModelPath = data.localModelPath;
  }
  if (data.offline) env.allowRemoteModels = false;
  if (data.wasmPaths) {
    if (!env.backends.onnx.wasm) throw new Error('ONNX WASM backend is unavailable');
    env.backends.onnx.wasm.wasmPaths = data.wasmPaths;
  }
  report(id, { phase: 'initializing', detail: 'Загружаем и запускаем Whisper' });
  const asr = await pipeline('automatic-speech-recognition', data.model || 'Xenova/whisper-small', {
    device: 'wasm',
    progress_callback: (detail: unknown) => report(id, { phase: 'initializing', detail: `Загружаем компоненты Whisper: ${String((detail as { file?: unknown })?.file ?? 'подготовка')}` }),
  });
  return {
    async transcribe(audio, progress, includeDiarization = true) {
      const size = 25 * 16000;
      const segments: TranscriptionResult['segments'] = [];
      const texts: string[] = [];
      const count = Math.ceil(audio.length / size);
      progress({ phase: 'transcribing', progress: 0 });
      for (let offset = 0; offset < audio.length; offset += size) {
        const slice = audio.subarray(offset, Math.min(offset + size, audio.length));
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
        progress({ phase: 'transcribing', progress: Math.min(1, (Math.floor(offset / size) + 1) / count) });
      }
      let status: TranscriptionResult['diarization'] = 'unavailable';
      if (includeDiarization) {
        try {
          const segRepo = 'onnx-community/pyannote-segmentation-3.0';
          const embRepo = 'onnx-community/wespeaker-voxceleb-resnet34-LM';
          const opts = { device: 'wasm' as const, dtype: 'q8' as const };
          report(id, { phase: 'initializing', detail: 'Проверяем разделение спикеров' });
          const [segModel, segProcessor, embModel, embProcessor] = await Promise.all([
            AutoModelForAudioFrameClassification.from_pretrained(segRepo, opts), AutoProcessor.from_pretrained(segRepo),
            AutoModel.from_pretrained(embRepo, opts), AutoProcessor.from_pretrained(embRepo),
          ]);
          try {
            const turns = await diarize(audio,
              async samples => (await segModel(await segProcessor(samples))).logits.tolist()[0] as number[][],
              async samples => {
                const output = await embModel(await embProcessor(samples));
                const tensor = output.embeddings ?? output.logits ?? Object.values(output)[0];
                return Float32Array.from(tensor.tolist()[0] as number[]);
              }, { ...DEFAULT_DIARIZE_CONFIG, clusterThreshold: 0.5 });
            for (const segment of segments) {
              let best = 0;
              for (const turn of turns) {
                const overlap = Math.max(0, Math.min(segment.end, turn.end) - Math.max(segment.start, turn.start));
                if (overlap > best) { best = overlap; segment.speaker = turn.speaker; }
              }
            }
            if (turns.length) status = 'available';
          } finally { await Promise.all([segModel.dispose(), embModel.dispose()]); }
        } catch (error) {
          progress({ phase: 'initializing', detail: `Автоматическое разделение спикеров недоступно: ${String(error)}` });
        }
      }
      return { text: texts.filter(Boolean).join(' '), segments, diarization: status };
    },
  };
}

async function handle(data: Request): Promise<void> {
  try {
    if (data.type === 'initialize') {
      if (activeModel !== data.model) {
        runtime = null;
        activeModel = data.model;
        initialization = createRuntime(data, data.id).then(created => { runtime = created; });
      }
      if (initialization) await initialization;
      if (!runtime) throw new Error('Модель не создала runtime');
      self.postMessage({ id: data.id, type: 'ready' });
      return;
    }
    if (!(data.audio instanceof Float32Array) || !data.audio.length) throw new Error('Audio contains no samples');
    if (!runtime) throw new Error('Модель распознавания ещё не готова');
    const result = await runtime.transcribe(data.audio, progress => report(data.id, progress), data.diarize);
    self.postMessage({ id: data.id, type: 'result', result });
  } catch (error) {
    if (data.type === 'initialize') { runtime = null; activeModel = null; initialization = null; }
    self.postMessage({ id: data.id, type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
}

self.onmessage = ({ data }: MessageEvent<Request>) => {
  queue = queue.then(() => handle(data));
};
