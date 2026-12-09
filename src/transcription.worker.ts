import { env, pipeline, AutoModel, AutoModelForAudioFrameClassification, AutoProcessor } from '@huggingface/transformers';
import { diarize, DEFAULT_DIARIZE_CONFIG } from '@yourdevice/engine';
import type { TranscriptionResult } from './transcription';

type Request = { audio: Float32Array; model?: string; wasmPaths?: string; offline?: boolean; localModelPath?: string };

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (!(data.audio instanceof Float32Array) || !data.audio.length) throw new Error('Audio contains no samples');
    if (data.model === 'gigaam-v3-ctc') {
      const { transcribeGigaam } = await import('./gigaam');
      const result = await transcribeGigaam(data.audio, data.offline ?? false, progress => self.postMessage({ type: 'progress', progress }));
      self.postMessage({ type: 'result', result });
      return;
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
    await asr.dispose();
    let status: TranscriptionResult['diarization'] = 'unavailable';
    try {
      const segRepo = 'onnx-community/pyannote-segmentation-3.0';
      const embRepo = 'onnx-community/wespeaker-voxceleb-resnet34-LM';
      const opts = { device: 'wasm' as const, dtype: 'q8' as const };
      const [segModel, segProcessor, embModel, embProcessor] = await Promise.all([
        AutoModelForAudioFrameClassification.from_pretrained(segRepo, opts), AutoProcessor.from_pretrained(segRepo),
        AutoModel.from_pretrained(embRepo, opts), AutoProcessor.from_pretrained(embRepo),
      ]);
      try {
        const turns = await diarize(data.audio,
          async audio => (await segModel(await segProcessor(audio))).logits.tolist()[0] as number[][],
          async audio => {
            const output = await embModel(await embProcessor(audio));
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
      self.postMessage({ type: 'progress', progress: { phase: 'loading', detail: { diarizationError: String(error) } } });
    }
    const result: TranscriptionResult = { text: texts.filter(Boolean).join(' '), segments, diarization: status };
    self.postMessage({ type: 'result', result });
  } catch (error) {
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
