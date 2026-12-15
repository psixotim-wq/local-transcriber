import { describe, it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { exportProject, importProject } from './project-archive';
import { listRecordings, saveRecording } from './storage';

describe('project archive', () => {
  it('rejects a blocked database open instead of hanging', async () => {
    const json = await exportProject({ id: 'blocked-import', title: 'x', createdAt: 1, audio: new Blob(['x']), segments: [] });
    const request = {} as IDBOpenDBRequest;
    const open = vi.spyOn(indexedDB, 'open').mockReturnValue(request);
    try {
      const outcome = importProject(json).then(() => 'resolved', () => 'rejected');
      await Promise.resolve();
      request.onblocked?.call(request, new Event('blocked') as IDBVersionChangeEvent);
      await expect(Promise.race([outcome, new Promise(resolve => setTimeout(() => resolve('still pending'), 20))])).resolves.toBe('rejected');
    } finally { open.mockRestore(); }
  });

  it('round trips audio and metadata into a separate stored recording', async () => {
    const original = { id: 'archive-original', title: 'Запись', createdAt: 123, audio: new Blob([new Uint8Array([0, 1, 255])], { type: 'audio/webm' }), segments: [{ id: 's', speaker: 'A', text: 'hello', start: 0, end: 1 }] };
    await saveRecording(original);
    const json = await exportProject(original);
    const imported = await importProject(json);
    expect(imported.id).not.toBe(original.id);
    expect(imported.title).toBe(original.title);
    expect(imported.segments).toEqual(original.segments);
    expect(imported.audio.type).toBe(original.audio.type);
    expect([...new Uint8Array(await imported.audio.arrayBuffer())]).toEqual([0, 1, 255]);
    expect((await listRecordings()).filter(x => [original.id, imported.id].includes(x.id))).toHaveLength(2);
  });

  it('rejects invalid documents without storing anything', async () => {
    const original = { id: 'validation', title: 'x', createdAt: 1, audio: new Blob(['x']), segments: [{ id: 'a', speaker: '', text: '', start: 0, end: 1 }] };
    const valid = JSON.parse(await exportProject(original));
    const corrupt = [
      '{',
      JSON.stringify({ ...valid, version: 2 }),
      JSON.stringify({ ...valid, extra: true }),
      JSON.stringify({ ...valid, audio: { ...valid.audio, data: 'eB==' } }),
      JSON.stringify({ ...valid, audio: { ...valid.audio, data: '!!!!' } }),
      JSON.stringify({ ...valid, recording: { ...valid.recording, createdAt: -1 } }),
      JSON.stringify({ ...valid, recording: { ...valid.recording, segments: [{ id: 'a', speaker: '', text: '', start: 2, end: 1 }] } }),
      JSON.stringify({ ...valid, recording: { ...valid.recording, segments: [original.segments[0], original.segments[0]] } }),
    ];
    const before = await listRecordings();
    for (const json of corrupt) await expect(importProject(json)).rejects.toThrow();
    expect(await listRecordings()).toEqual(before);
  });

  it('does not overwrite an existing id even on a UUID collision', async () => {
    const original = { id: 'collision', title: 'original', createdAt: 1, audio: new Blob(['keep']), segments: [] };
    await saveRecording(original);
    const json = await exportProject(original);
    const random = vi.spyOn(crypto, 'randomUUID').mockReturnValue('collision' as `${string}-${string}-${string}-${string}-${string}`);
    try { await expect(importProject(json)).rejects.toThrow(); } finally { random.mockRestore(); }
    const stored = (await listRecordings()).find(x => x.id === 'collision');
    expect(stored?.title).toBe('original');
    expect(await stored?.audio.text()).toBe('keep');
  });

  it('preserves incomplete status and supports repeated import', async () => {
    const json = await exportProject({ id: 'checkpoint', title: '', createdAt: 0, audio: new Blob([]), segments: [], incomplete: true });
    const a = await importProject(json);
    const b = await importProject(json);
    expect(a.incomplete).toBe(true);
    expect(b.id).not.toBe(a.id);
  });

  it('enforces the audio and document size limits before allocation', async () => {
    const { MAX_AUDIO_BYTES, MAX_ARCHIVE_CHARS } = await import('./project-archive');
    const tooLarge = { id: 'large', title: '', createdAt: 0, audio: new Blob([new Uint8Array(MAX_AUDIO_BYTES + 1)]), segments: [] };
    await expect(exportProject(tooLarge)).rejects.toThrow();
    await expect(importProject(' '.repeat(MAX_ARCHIVE_CHARS + 1))).rejects.toThrow();
  });
});
