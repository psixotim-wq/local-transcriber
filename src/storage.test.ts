import { describe, it, expect } from 'vitest';
import 'fake-indexeddb/auto';
import { clearRecordingChunks, finalizeRecording, getRecordingAudio, saveRecording, saveRecordingChunk, listRecordings, deleteRecording } from './storage';

describe('local storage', () => {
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

    await saveRecordingChunk({ ...active, audio: new Blob() }, 0, new Blob(['remove me']));
    await clearRecordingChunks(active.id);
    expect((await getRecordingAudio(active.id)).size).toBe(0);
  });
});
