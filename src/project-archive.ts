import type { Recording, Segment } from './storage';

// Version 1 is a single UTF-8 JSON document; audio.data is canonical RFC 4648 base64.
export const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
export const MAX_ARCHIVE_CHARS = Math.ceil(MAX_AUDIO_BYTES / 3) * 4 + 16 * 1024 * 1024;
const MAX_TEXT = 1024 * 1024;
const MAX_SEGMENTS = 100_000;
const fail = (message: string): never => { throw new Error(`Архив проекта: ${message}`); };
const object = (value: unknown, keys: string[], optional: string[] = []): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('ожидался объект');
  const v = value as Record<string, unknown>;
  if (keys.some(k => !Object.hasOwn(v, k)) || Object.keys(v).some(k => !keys.includes(k) && !optional.includes(k))) return fail('неверные поля');
  return v;
};
const text = (value: unknown, max = MAX_TEXT): string => {
  if (typeof value !== 'string' || value.length > max) return fail('неверная строка или превышен лимит');
  return value;
};
const number = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fail('неверное число');
  return value;
};
function segments(value: unknown): Segment[] {
  if (!Array.isArray(value) || value.length > MAX_SEGMENTS) return fail('неверные сегменты или превышен лимит');
  const ids = new Set<string>();
  return value.map(raw => {
    const v = object(raw, ['id', 'speaker', 'text'], ['start', 'end']);
    const id = text(v.id, 1024);
    if (!id || ids.has(id)) return fail('пустой или повторяющийся id сегмента');
    ids.add(id);
    const result: Segment = { id, speaker: text(v.speaker), text: text(v.text) };
    if (Object.hasOwn(v, 'start')) result.start = number(v.start);
    if (Object.hasOwn(v, 'end')) result.end = number(v.end);
    if (result.start !== undefined && result.end !== undefined && result.end < result.start) return fail('неверный диапазон сегмента');
    return result;
  });
}
function metadata(value: unknown) {
  const v = object(value, ['title', 'createdAt', 'segments'], ['incomplete']);
  const title = text(v.title);
  const createdAt = number(v.createdAt);
  if (!Number.isSafeInteger(createdAt)) return fail('неверная дата');
  const result: { title: string; createdAt: number; segments: Segment[]; incomplete?: boolean } = { title, createdAt, segments: segments(v.segments) };
  if (Object.hasOwn(v, 'incomplete')) {
    if (typeof v.incomplete !== 'boolean') return fail('неверный статус');
    result.incomplete = v.incomplete;
  }
  return result;
}
function encode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function decode(data: unknown): Uint8Array<ArrayBuffer> {
  const s = text(data, Math.ceil(MAX_AUDIO_BYTES / 3) * 4);
  if (s.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)) return fail('неверный base64');
  const size = s.length / 4 * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);
  if (size > MAX_AUDIO_BYTES) return fail('аудио превышает лимит');
  const binary = atob(s);
  if (btoa(binary) !== s) return fail('неканонический base64');
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function mime(value: unknown): string {
  const type = text(value, 255);
  if (/[^\x20-\x7e]/.test(type) || type !== type.toLowerCase()) return fail('неверный MIME-тип');
  return type;
}
export async function exportProject(recording: Recording): Promise<string> {
  if (!(recording.audio instanceof Blob) || recording.audio.size > MAX_AUDIO_BYTES) return fail('неверное аудио или превышен лимит');
  const meta = metadata({ title: recording.title, createdAt: recording.createdAt, segments: recording.segments, ...(recording.incomplete === undefined ? {} : { incomplete: recording.incomplete }) });
  const json = JSON.stringify({ format: 'local-transcriber-project', version: 1, recording: meta, audio: { type: mime(recording.audio.type), data: encode(new Uint8Array(await recording.audio.arrayBuffer())) } });
  if (json.length > MAX_ARCHIVE_CHARS) return fail('архив превышает лимит');
  return json;
}

/** Validates fully before opening a write transaction. add() prevents overwrites atomically. */
export async function importProject(json: string): Promise<Recording> {
  if (typeof json !== 'string' || json.length > MAX_ARCHIVE_CHARS) return fail('неверный архив или превышен лимит');
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return fail('неверный JSON'); }
  const root = object(parsed, ['format', 'version', 'recording', 'audio']);
  if (root.format !== 'local-transcriber-project' || root.version !== 1) return fail('неподдерживаемый формат или версия');
  const meta = metadata(root.recording);
  const audio = object(root.audio, ['type', 'data']);
  const type = mime(audio.type);
  const bytes = decode(audio.data);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('local-transcriber', 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('recordings')) request.result.createObjectStore('recordings', { keyPath: 'id' });
      if (!request.result.objectStoreNames.contains('recordingChunks')) request.result.createObjectStore('recordingChunks', { keyPath: ['recordingId', 'sequence'] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const recording: Recording = { id: crypto.randomUUID(), ...meta, audio: new Blob([bytes], { type }) };
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(['recordings', 'recordingChunks'], 'readwrite');
      const chunks = tx.objectStore('recordingChunks').getKey(IDBKeyRange.bound([recording.id, 0], [recording.id, Number.MAX_SAFE_INTEGER]));
      chunks.onsuccess = () => { if (chunks.result !== undefined) tx.abort(); else tx.objectStore('recordings').add(recording); };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('Не удалось импортировать запись: конфликт id или транзакция отменена'));
      tx.onerror = () => {};
    });
    return recording;
  } finally { database.close(); }
}
