import { describe, it, expect } from 'vitest';
import 'fake-indexeddb/auto';
import { saveRecording, listRecordings, deleteRecording } from './storage';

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
});
