import { describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { AudioBufferFullError, EmergencyAudioBuffer, loadCommittedAudioChunks } from './emergency-audio';
import { saveRecordingChunk } from './storage';

describe('emergency audio buffer', () => {
  it('retains quota-failed and subsequent chunks in order after persisted prefix', async () => {
    const stored: Blob[] = [];
    const buffer = new EmergencyAudioBuffer({ maxBytes: 100, save: async (_sequence, blob) => {
      if (stored.length) throw new DOMException('quota', 'QuotaExceededError');
      stored.push(blob);
    }, loadPrefix: async () => stored });
    await buffer.append(new Blob(['one'], { type: 'audio/webm' }));
    await buffer.append(new Blob(['two']));
    await buffer.append(new Blob(['three']));
    expect(buffer.status.kind).toBe('degraded');
    expect(buffer.status.error?.name).toBe('QuotaExceededError');
    expect(await (await buffer.export()).text()).toBe('onetwothree');
  });

  it('refuses overflow without discarding earlier data or accepting later chunks', async () => {
    const buffer = new EmergencyAudioBuffer({ maxBytes: 3, save: async () => { throw new Error('offline'); }, loadPrefix: async () => [] });
    await buffer.append(new Blob(['abc']));
    const rejected = new Blob(['d']);
    await expect(buffer.append(rejected)).rejects.toBeInstanceOf(AudioBufferFullError);
    expect(buffer.status).toMatchObject({ kind: 'overflow', retainedBytes: 3, retainedChunks: 1 });
    expect(await (await buffer.export()).text()).toBe('abc');
    expect(await rejected.text()).toBe('d');
    await expect(buffer.append(new Blob())).rejects.toBeInstanceOf(AudioBufferFullError);
  });

  it('rejects concurrent append and export without taking the supplied blob', async () => {
    let finish!: () => void;
    const buffer = new EmergencyAudioBuffer({ maxBytes: 10, save: () => new Promise<void>(resolve => { finish = resolve; }), loadPrefix: async () => [new Blob(['a'])] });
    const first = buffer.append(new Blob(['a']));
    await expect(buffer.append(new Blob(['b']))).rejects.toThrow();
    await expect(buffer.export()).rejects.toThrow();
    finish(); await first;
    expect(await (await buffer.export()).text()).toBe('a');
  });

  it('fails export rather than silently returning an incomplete prefix', async () => {
    const buffer = new EmergencyAudioBuffer({ maxBytes: 10, save: async () => {}, loadPrefix: async () => [] });
    await buffer.append(new Blob(['a']));
    await expect(buffer.export()).rejects.toThrow('префикс');
  });

  it('reads a real committed IndexedDB prefix and joins the in-memory tail', async () => {
    const recording = { id: 'emergency-test', title: '', createdAt: 1, audio: new Blob(), segments: [] };
    const buffer = new EmergencyAudioBuffer({ maxBytes: 10, save: async (seq, blob) => {
      if (seq === 1) throw new DOMException('quota', 'QuotaExceededError');
      await saveRecordingChunk(recording, seq, blob);
    }, loadPrefix: () => loadCommittedAudioChunks(recording.id) });
    await buffer.append(new Blob(['a']));
    await buffer.append(new Blob(['b']));
    expect(await (await buffer.export()).text()).toBe('ab');
    await saveRecordingChunk(recording, 2, new Blob(['c']));
    await expect(buffer.export()).rejects.toThrow('пропуск');
  });

  it('preserves overflow blobs including the final event for a complete export', async () => {
    const buffer = new EmergencyAudioBuffer({ maxBytes: 3, save: async () => { throw new Error('offline'); }, loadPrefix: async () => [] });
    await buffer.append(new Blob(['abc']));
    await buffer.appendOrRetainOverflow(new Blob(['d']));
    await buffer.appendOrRetainOverflow(new Blob(['e']));
    expect(buffer.status.kind).toBe('overflow');
    expect(await (await buffer.export()).text()).toBe('abcde');
  });

  it('closes a database that opens after a blocked request has already failed', async () => {
    const open = indexedDB.open.bind(indexedDB);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = open('late-blocked-open', 2);
      request.onupgradeneeded = () => { request.result.createObjectStore('recordingChunks'); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    const close = vi.spyOn(database, 'close');
    const request = { result: database, onblocked: null, onerror: null, onsuccess: null, onupgradeneeded: null } as unknown as IDBOpenDBRequest;
    const openSpy = vi.spyOn(indexedDB, 'open').mockReturnValue(request);
    try {
      const pending = loadCommittedAudioChunks('blocked-recording');
      request.onblocked?.call(request, new Event('blocked') as IDBVersionChangeEvent);
      await expect(pending).rejects.toThrow('заблокировано');
      request.onsuccess?.call(request, new Event('success') as IDBVersionChangeEvent);
      expect(close).toHaveBeenCalled();
    } finally { openSpy.mockRestore(); close.mockRestore(); }
  });

  it('validates the configured byte limit', () => {
    expect(() => new EmergencyAudioBuffer({ maxBytes: Infinity, save: async () => {}, loadPrefix: async () => [] })).toThrow(RangeError);
  });
});
