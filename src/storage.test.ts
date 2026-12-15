import { describe, it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { clearRecordingChunks, deleteRecordingAudio, finalizeRecording, getRecordingAudio, saveRecording, saveRecordingChunk, listRecordings, deleteRecording } from './storage';

describe('local storage', () => {
  it('rejects a blocked database open and closes a late success', async () => {
    const request = {} as IDBOpenDBRequest;
    const close = vi.fn();
    const open = vi.spyOn(indexedDB, 'open').mockReturnValue(request);
    try {
      const result = listRecordings();
      const assertion = expect(result).rejects.toThrow();
      request.onblocked!.call(request, new Event('blocked') as IDBVersionChangeEvent);
      await assertion;
      Object.defineProperty(request, 'result', { value: { close } });
      request.onsuccess!.call(request, new Event('success'));
      expect(close).toHaveBeenCalledOnce();
    } finally { open.mockRestore(); }
  }, 1000);

  it('aborts a versionchange that arrives after a blocked open has rejected', async () => {
    const request = {} as IDBOpenDBRequest;
    const createObjectStore = vi.fn();
    const abort = vi.fn();
    const open = vi.spyOn(indexedDB, 'open').mockReturnValue(request);
    const database = { objectStoreNames: { contains: () => false }, createObjectStore, close: vi.fn() } as unknown as IDBDatabase;
    try {
      const result = listRecordings();
      const assertion = expect(result).rejects.toThrow();
      request.onblocked!.call(request, new Event('blocked') as IDBVersionChangeEvent);
      await assertion;
      Object.defineProperty(request, 'result', { value: database });
      Object.defineProperty(request, 'transaction', { value: { abort } });
      request.onupgradeneeded!.call(request, new Event('upgradeneeded') as IDBVersionChangeEvent);
      expect(abort).toHaveBeenCalledOnce();
      expect(createObjectStore).not.toHaveBeenCalled();
    } finally { open.mockRestore(); }
  }, 1000);

  it('times out a stalled database open and closes a late success', async () => {
    vi.useFakeTimers();
    const request = {} as IDBOpenDBRequest;
    const close = vi.fn();
    const open = vi.spyOn(indexedDB, 'open').mockReturnValue(request);
    try {
      const result = listRecordings();
      const assertion = expect(result).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(30000);
      await assertion;
      Object.defineProperty(request, 'result', { value: { close } });
      request.onsuccess!.call(request, new Event('success'));
      expect(close).toHaveBeenCalledOnce();
    } finally { open.mockRestore(); vi.useRealTimers(); }
  });
  it('retries identical chunks without overwriting and rejects conflicting bytes for the same sequence', async () => {
    const active = { id: 'duplicate-chunk-safety', title: 'Original', createdAt: 1, audio: new Blob(), segments: [], incomplete: true };
    await saveRecordingChunk(active, 0, new Blob(['safe'], { type: 'audio/webm' }));
    await expect(saveRecordingChunk(active, 0, new Blob(['safe'], { type: 'audio/webm' }))).resolves.toBeUndefined();
    await expect(saveRecordingChunk({ ...active, title: 'Changed' }, 0, new Blob(['evil'], { type: 'audio/webm' }))).rejects.toThrow();
    expect(await (await getRecordingAudio(active.id)).text()).toBe('safe');
    expect((await listRecordings()).find(x => x.id === active.id)?.title).toBe('Original');
    await deleteRecording(active.id);
  });

  it('rejects gaps without finalizing or deleting chunks', async () => {
    const active = { id: 'gap-check', title: 'Active', createdAt: 1, audio: new Blob(), segments: [], incomplete: true };
    await saveRecordingChunk(active, 0, new Blob(['a']));
    await saveRecordingChunk(active, 2, new Blob(['b']));
    await expect(getRecordingAudio(active.id)).rejects.toThrow();
    await expect(finalizeRecording({ ...active, audio: new Blob(['ab']) })).rejects.toThrow();
    expect((await listRecordings()).find(x => x.id === active.id)?.incomplete).toBe(true);
    await saveRecordingChunk(active, 1, new Blob(['c']));
    expect(await (await getRecordingAudio(active.id)).text()).toBe('acb');
    await deleteRecording(active.id);
  });
  it('saves, loads, updates and independently deletes recordings', async () => {
    const a = { id: 'a', title: 'One', createdAt: 1, audio: new Blob(['audio'], {type:'audio/webm'}), segments: [] };
    const b = { ...a, id: 'b', title: 'Two' };
    await saveRecording(a); await saveRecording(b);
    await saveRecording({ ...a, title: 'Edited' });
    expect((await listRecordings()).find(x => x.id === 'a')?.title).toBe('Edited');
    await deleteRecording('a');
    expect((await listRecordings()).map(x => x.id)).toEqual(['b']);
  });

  it('preserves an incomplete recording checkpoint and finalized audio in the same record', async () => {
    const initial = { id: 'active-session', title: 'Active', createdAt: 1, audio: new Blob(['part one'], { type: 'audio/webm' }), segments: [] };
    await saveRecording(initial);
    const checkpoint = await listRecordings();
    expect(checkpoint.find(x => x.id === initial.id)?.audio.size).toBe(8);

    await saveRecording({ ...initial, audio: new Blob(['part one and two'], { type: 'audio/webm' }) });
    const recovered = (await listRecordings()).find(x => x.id === initial.id);
    expect(recovered?.audio.size).toBe(16);
    expect(recovered?.segments).toEqual([]);
  });

  it('rolls back a failed chunk transaction and preserves earlier audio', async () => {
    const active = { id: 'abort-chunk', title: 'Active', createdAt: 1, audio: new Blob(), segments: [], incomplete: true };
    await saveRecordingChunk(active, 0, new Blob(['safe']));
    const original = IDBObjectStore.prototype.add;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      const request = key === undefined ? original.call(this, value) : original.call(this, value, key);
      if (this.name === 'recordingChunks') this.transaction.abort();
      return request;
    });
    try {
      await expect(saveRecordingChunk({ ...active, title: 'not committed' }, 1, new Blob(['lost']))).rejects.toThrow();
    } finally { spy.mockRestore(); }
    expect(await (await getRecordingAudio(active.id)).text()).toBe('safe');
    expect((await listRecordings()).find(x => x.id === active.id)?.title).toBe('Active');
  });

  it('rejects an incomplete snapshot that arrives after finalization', async () => {
    const active = { id: 'late-snapshot', title: 'Active', createdAt: 1, audio: new Blob(), segments: [], incomplete: true };
    await saveRecordingChunk(active, 0, new Blob(['durable']));
    await finalizeRecording({ ...active, audio: new Blob(['durable']) });
    await expect(saveRecording(active)).rejects.toThrow();
    expect(await (await listRecordings()).find(x => x.id === active.id)!.audio.text()).toBe('durable');
  });

  it('rejects a chunk arriving after finalization without changing audio or metadata', async () => {
    const active = { id: 'late-chunk', title: 'Active', createdAt: 1, audio: new Blob(), segments: [], incomplete: true };
    await saveRecordingChunk(active, 0, new Blob(['durable']));
    await finalizeRecording({ ...active, title: 'Final', audio: new Blob(['durable']) });
    await expect(saveRecordingChunk(active, 1, new Blob(['late']))).rejects.toThrow();
    const saved = (await listRecordings()).find(x => x.id === active.id)!;
    expect(saved.title).toBe('Final');
    expect(saved.incomplete).toBe(false);
    expect(await saved.audio.text()).toBe('durable');
    expect((await getRecordingAudio(active.id)).size).toBe(0);
  });

  it('atomically removes audio and chunks while saving text changes', async () => {
    const active = { id: 'delete-audio', title: 'Old', createdAt: 1, audio: new Blob(), segments: [], incomplete: true };
    await saveRecordingChunk(active, 0, new Blob(['chunk']));
    await deleteRecordingAudio({ ...active, title: 'Edited', segments: [{ id: 's', speaker: 'A', text: 'kept' }] });
    const saved = (await listRecordings()).find(x => x.id === active.id)!;
    expect(saved.title).toBe('Edited');
    expect(saved.segments[0].text).toBe('kept');
    expect(saved.audio.size).toBe(0);
    expect((await getRecordingAudio(active.id)).size).toBe(0);
  });

  it('rolls back deletion of audio and metadata when chunk deletion aborts', async () => {
    const active = { id: 'abort-audio-delete', title: 'Original', createdAt: 1, audio: new Blob(), segments: [], incomplete: true };
    await saveRecordingChunk(active, 0, new Blob(['safe']));
    const original = IDBObjectStore.prototype.delete;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      const request = original.call(this, key);
      if (this.name === 'recordingChunks') this.transaction.abort();
      return request;
    });
    try {
      await expect(deleteRecordingAudio({ ...active, title: 'Changed' })).rejects.toThrow();
    } finally { spy.mockRestore(); }
    const saved = (await listRecordings()).find(x => x.id === active.id)!;
    expect(saved.title).toBe('Original');
    expect(await saved.audio.text()).toBe('safe');
    expect(await (await getRecordingAudio(active.id)).text()).toBe('safe');
  });

  it('refuses a stale final snapshot without deleting saved chunks', async () => {
    const active = { id: 'stale-final', title: 'Active', createdAt: 1, audio: new Blob(), segments: [], incomplete: true };
    await saveRecordingChunk(active, 0, new Blob(['first']));
    await saveRecordingChunk(active, 1, new Blob(['second']));
    await expect(finalizeRecording({ ...active, audio: new Blob(['first']) })).rejects.toThrow();
    expect(await (await getRecordingAudio(active.id)).text()).toBe('firstsecond');
    expect((await listRecordings()).find(x => x.id === active.id)?.incomplete).toBe(true);
  });

  it('stores chunks incrementally, restores their order, and atomically finalizes without losing legacy records', async () => {
    const legacy = { id: 'legacy', title: 'Old', createdAt: 1, audio: new Blob(['old audio'], { type: 'audio/webm' }), segments: [] };
    const active = { id: 'chunked', title: 'Chunked', createdAt: 2, audio: new Blob(), segments: [], incomplete: true };
    await saveRecording(legacy);
    await saveRecordingChunk(active, 1, new Blob(['second'], { type: 'audio/webm' }));
    await saveRecordingChunk(active, 0, new Blob(['first'], { type: 'audio/webm' }));
    expect((await getRecordingAudio(active.id)).size).toBe(11);
    const recovered = (await listRecordings()).find(x => x.id === active.id);
    expect(recovered?.audio.size).toBe(11);
    expect(recovered?.incomplete).toBe(true);

    await finalizeRecording({ ...active, audio: new Blob(['firstsecond'], { type: 'audio/webm' }), incomplete: false });
    expect((await getRecordingAudio(active.id)).size).toBe(0);
    const all = await listRecordings();
    expect(all.find(x => x.id === active.id)?.audio.size).toBe(11);
    expect(all.find(x => x.id === active.id)?.incomplete).toBe(false);
    expect(all.find(x => x.id === legacy.id)?.audio.size).toBe(9);

    const disposable = { ...active, id: 'chunk-clear' };
    await saveRecordingChunk(disposable, 0, new Blob(['remove me']));
    await clearRecordingChunks(disposable.id);
    expect((await getRecordingAudio(disposable.id)).size).toBe(0);
  });
});
