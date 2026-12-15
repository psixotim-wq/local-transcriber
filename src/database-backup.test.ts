import { describe, it, expect } from 'vitest';
import 'fake-indexeddb/auto';
import { exportDatabaseBackup, importDatabaseBackup, createLocalDatabaseBackup } from './database-backup';

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(`backup-test-${crypto.randomUUID()}`, 2);
    r.onupgradeneeded = () => { r.result.createObjectStore('recordings', { keyPath: 'id' }); r.result.createObjectStore('recordingChunks', { keyPath: ['recordingId', 'sequence'] }); };
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
  });
}
async function write(db: IDBDatabase, store: string, value: unknown) {
  await new Promise<void>((resolve, reject) => { const tx = db.transaction(store, 'readwrite'); tx.objectStore(store).add(value); tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
}
async function all(db: IDBDatabase, store: string): Promise<any[]> {
  return new Promise((resolve, reject) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
describe('database backup', () => {
  it('preserves and migrates a v1 database before creating a backup', async () => {
    const legacy = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('local-transcriber', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('recordings', { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await write(legacy, 'recordings', { id: 'legacy-v1', title: 'Preserved', createdAt: 1, audio: new Blob(['legacy']), segments: [] });
    legacy.close();
    const archive = JSON.parse(await createLocalDatabaseBackup());
    expect(archive.payload).toContain('legacy-v1');
  });

  it('exports the application database through the safe convenience entry point', async () => {
    const appDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('local-transcriber', 2);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('recordings')) request.result.createObjectStore('recordings', { keyPath: 'id' });
        if (!request.result.objectStoreNames.contains('recordingChunks')) request.result.createObjectStore('recordingChunks', { keyPath: ['recordingId', 'sequence'] });
      };
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const id = `backup-entry-${crypto.randomUUID()}`;
    try {
      await write(appDb, 'recordings', { id, title: 'Synthetic', createdAt: 1, audio: new Blob(['backup']) });
      const archive = JSON.parse(await createLocalDatabaseBackup());
      expect(archive.format).toBe('local-transcriber-database');
      expect(archive.payload).toContain(id);
    } finally { appDb.close(); }
  });

  it('restores a backup as new copies without overwriting existing rows', async () => {
    const source = await database(), target = await database();
    try {
      await write(source, 'recordings', { id: 'shared', title: 'Backup copy', audio: new Blob(['new']), segments: [] });
      await write(source, 'recordingChunks', { recordingId: 'shared', sequence: 0, blob: new Blob(['chunk']) });
      await write(source, 'recordingChunks', { recordingId: 'orphan-source', sequence: 4, blob: new Blob(['orphan']) });
      await write(target, 'recordings', { id: 'shared', title: 'Keep original', audio: new Blob(['old']), segments: [] });
      const result = await importDatabaseBackup(target, await exportDatabaseBackup(source), 'copy');
      const records = await all(target, 'recordings'), chunks = await all(target, 'recordingChunks');
      expect(result).toEqual({ recordings: 1, chunks: 2 });
      expect(records.find(x => x.id === 'shared')?.title).toBe('Keep original');
      const imported = records.find(x => x.title === 'Backup copy');
      expect(imported?.id).not.toBe('shared');
      expect(await imported.audio.text()).toBe('new');
      expect(chunks.find(x => x.blob.size === 5)?.recordingId).toBe(imported?.id);
      expect(chunks.find(x => x.blob.size === 6)?.recordingId).not.toBe('orphan-source');
    } finally { source.close(); target.close(); }
  });

  it('does not export an archive that exceeds the importer character limit after JSON escaping', async () => {
    const source = await database();
    try {
      await write(source, 'recordings', { id: 'large', text: '"'.repeat(7 * 1024 * 1024) });
      await expect(exportDatabaseBackup(source)).rejects.toThrow(/archive limit/);
    } finally { source.close(); }
  });
  it('rejects corrupted payload without changing destination', async () => {
    const source = await database(), target = await database();
    try {
      await write(source, 'recordings', { id: 'a', audio: new Blob(['ok']) });
      const root = JSON.parse(await exportDatabaseBackup(source)); root.payload = root.payload.replace('"a"', '"b"');
      await expect(importDatabaseBackup(target, JSON.stringify(root))).rejects.toThrow(/hash/);
      expect(await all(target, 'recordings')).toEqual([]);
    } finally { source.close(); target.close(); }
  });
  it('refuses nonempty target without changing either store', async () => {
    const source = await database(), target = await database();
    try {
      await write(source, 'recordings', { id: 'source' });
      await write(target, 'recordingChunks', { recordingId: 'orphan', sequence: 5, blob: new Blob(['safe']) });
      await expect(importDatabaseBackup(target, await exportDatabaseBackup(source))).rejects.toThrow(/empty/);
      expect(await all(target, 'recordings')).toEqual([]);
      expect(await (await all(target, 'recordingChunks'))[0].blob.text()).toBe('safe');
    } finally { source.close(); target.close(); }
  });
  it('aborts whole restore when duplicate keys occur', async () => {
    const source = await database(), target = await database();
    try {
      await write(source, 'recordings', { id: 'a' });
      const root = JSON.parse(await exportDatabaseBackup(source));
      const payload = JSON.parse(root.payload); payload.recordings.push(payload.recordings[0]); root.payload = JSON.stringify(payload);
      root.sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(root.payload))), x => x.toString(16).padStart(2, '0')).join('');
      await expect(importDatabaseBackup(target, JSON.stringify(root))).rejects.toThrow();
      expect(await all(target, 'recordings')).toEqual([]);
    } finally { source.close(); target.close(); }
  });
  it('rejects unsupported structured clone values instead of losing them', async () => {
    const source = await database();
    try { await write(source, 'recordings', { id: 'a', when: new Date() }); await expect(exportDatabaseBackup(source)).rejects.toThrow(/unsupported/); }
    finally { source.close(); }
  });
  it('roundtrips both stores including orphan chunks and their exact sequence', async () => {
    const source = await database(), target = await database();
    try {
      await write(source, 'recordings', { id: 'a', title: 'title', createdAt: 12, segments: [{ id: 's', text: 'text', speaker: 'x' }], audio: new Blob(['audio'], { type: 'audio/webm' }), incomplete: true });
      await write(source, 'recordingChunks', { recordingId: 'orphan', sequence: 42, blob: new Blob(['chunk'], { type: 'audio/ogg' }), extra: 'metadata' });
      const archive = await exportDatabaseBackup(source);
      await importDatabaseBackup(target, archive);
      const recordings = await all(target, 'recordings'), chunks = await all(target, 'recordingChunks');
      expect(recordings[0].title).toBe('title'); expect(await recordings[0].audio.text()).toBe('audio');
      expect(chunks[0].sequence).toBe(42); expect(chunks[0].extra).toBe('metadata'); expect(await chunks[0].blob.text()).toBe('chunk');
    } finally { source.close(); target.close(); }
  });
});
