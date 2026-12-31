import { createFile, MP4BoxBuffer, type Movie, type Sample } from 'mp4box';

const READ_BYTES = 1024 * 1024;
const MAX_METADATA_BYTES = 64 * READ_BYTES;
const MAX_BATCH_BYTES = 8 * READ_BYTES;
export const LONG_AUDIO_SECONDS = 120;
export const MAX_WINDOW_SECONDS = 25;
const abortIf = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('Aborted', 'AbortError'); };

export async function isMp4Audio(file: Blob): Promise<boolean> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  return bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp';
}

export type AudioIndex = { samples: Sample[]; config: AudioDecoderConfig; duration: number };

/** Read just the MP4 index. MP4Box skips the media payload of a large mdat. */
export async function readMp4Index(file: Blob, signal?: AbortSignal): Promise<AudioIndex> {
  const mp4 = createFile(false);
  let info: Movie | undefined;
  let failure: string | undefined;
  mp4.onReady = movie => { info = movie; };
  mp4.onError = (_module, message) => { failure = message || 'Некорректный контейнер M4A'; };
  let offset = 0, read = 0;
  while (!info && offset < file.size && read < MAX_METADATA_BYTES) {
    abortIf(signal);
    const data = await file.slice(offset, Math.min(file.size, offset + READ_BYTES)).arrayBuffer();
    read += data.byteLength;
    const next = mp4.appendBuffer(MP4BoxBuffer.fromArrayBuffer(data, offset));
    if (failure) throw new Error(failure);
    if (!Number.isFinite(next) || next <= offset) throw new Error('Не удалось прочитать индекс M4A');
    offset = next;
  }
  if (!info) throw new Error('Индекс M4A отсутствует или повреждён');
  if (info.isFragmented) throw new Error('Фрагментированный MP4 пока не поддерживается для длинных записей');
  const track = info.audioTracks[0];
  if (!track?.audio || !track.codec.startsWith('mp4a.')) throw new Error('В M4A не найден поддерживаемый AAC-трек');
  const samples = mp4.getTrackSamplesInfo(track.id);
  if (!samples.length) throw new Error('В M4A нет аудиосэмплов');
  const entry = samples[0].description as unknown as { esds?: { esd?: { findDescriptor(tag: number): { findDescriptor(tag: number): { data?: Uint8Array } } } } };
  const description = entry.esds?.esd?.findDescriptor(4)?.findDescriptor(5)?.data;
  if (!description?.length) throw new Error('M4A не содержит описания AAC-кодека');
  const duration = track.samples_duration / track.timescale;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Некорректная длительность M4A');
  return { samples, duration, config: { codec: track.codec, sampleRate: track.audio.sample_rate, numberOfChannels: track.audio.channel_count, description: new Uint8Array(description) } };
}

export function sampleWindows(samples: Sample[], fileSize: number) {
  const windows: { start: number; end: number; from: number; to: number }[] = [];
  let start = 0, from = 0, to = 0, seconds = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!Number.isSafeInteger(s.offset) || !Number.isSafeInteger(s.size) || s.size <= 0 || s.offset < 0 || s.offset + s.size > fileSize || !Number.isFinite(s.duration) || s.duration <= 0 || s.timescale <= 0) throw new Error('Повреждённый индекс аудиосэмплов');
    const end = s.offset + s.size;
    const duration = s.duration / s.timescale;
    if (duration > MAX_WINDOW_SECONDS || s.size > MAX_BATCH_BYTES) throw new Error('Слишком большой аудиосэмпл');
    if (i > start && (seconds + duration > MAX_WINDOW_SECONDS || Math.max(to, end) - Math.min(from, s.offset) > MAX_BATCH_BYTES)) {
      windows.push({ start, end: i, from, to });
      start = i; seconds = 0; from = s.offset; to = end;
    }
    if (i === start) { from = s.offset; to = end; }
    else { from = Math.min(from, s.offset); to = Math.max(to, end); }
    seconds += duration;
  }
  if (samples.length > start) windows.push({ start, end: samples.length, from, to });
  return windows;
}

/** Decode one bounded window at a time; backpressure is the caller's awaited recognition. */
export async function* decodeMp4Windows(file: Blob, index: AudioIndex, signal?: AbortSignal): AsyncGenerator<{ samples: Float32Array; sampleRate: number; progress: number }> {
  if (typeof AudioDecoder === 'undefined' || typeof EncodedAudioChunk === 'undefined') throw new Error('Браузер не поддерживает потоковое декодирование AAC. Откройте приложение в актуальном Chrome/Edge');
  const support = await AudioDecoder.isConfigSupported(index.config);
  if (!support.supported) throw new Error('Этот браузер не поддерживает AAC-кодек записи');
  const windows = sampleWindows(index.samples, file.size);
  let parts: Float32Array[] = [], rate = 0, frameCount = 0, failure: unknown;
  const decoder = new AudioDecoder({
    error: error => { failure = error; },
    output: data => {
      try {
        if (rate && rate !== data.sampleRate) throw new Error('Частота дискретизации AAC меняется');
        rate = data.sampleRate;
        const frames = data.numberOfFrames;
        const mono = new Float32Array(frames);
        const plane = new Float32Array(frames);
        for (let ch = 0; ch < data.numberOfChannels; ch++) {
          data.copyTo(plane, { planeIndex: ch, format: 'f32-planar' });
          for (let i = 0; i < frames; i++) mono[i] += plane[i] / data.numberOfChannels;
        }
        frameCount += frames;
        if (frameCount > rate * (MAX_WINDOW_SECONDS + 2)) throw new Error('Декодер превысил размер окна');
        parts.push(mono);
      } catch (error) { failure = error; }
      finally { data.close(); }
    },
  });
  try {
    decoder.configure(support.config ?? index.config);
    for (const w of windows) {
      abortIf(signal);
      const encoded = await file.slice(w.from, w.to).arrayBuffer();
      parts = []; frameCount = 0;
      for (let i = w.start; i < w.end; i++) {
        const s = index.samples[i];
        const timestamp = Math.round(s.cts / s.timescale * 1e6);
        decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp, duration: Math.max(1, Math.round(s.duration / s.timescale * 1e6)), data: new Uint8Array(encoded, s.offset - w.from, s.size) }));
      }
      await decoder.flush();
      if (failure) throw failure;
      abortIf(signal);
      if (!frameCount) throw new Error('AAC-декодер вернул пустой фрагмент');
      const audio = new Float32Array(frameCount);
      let offset = 0;
      for (const part of parts) { audio.set(part, offset); offset += part.length; }
      parts = [];
      yield { samples: audio, sampleRate: rate, progress: w.end / index.samples.length };
    }
  } finally { if (decoder.state !== 'closed') decoder.close(); }
}