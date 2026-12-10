import { describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { listRecordings } from './storage';

describe('IndexedDB v1 to v2 migration', () => {
  it('adds the chunk store and preserves existing recordings', async () => {
    const opened = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('local-transcriber', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('recordings', { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = opened.transaction('recordings', 'readwrite');
      tx.objectStore('recordings').put({ id: 'before-upgrade', title: 'Legacy', createdAt: 1, audio: new Blob(['preserved']), segments: [] });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    opened.close();

    const records = await listRecordings();
    expect(records.find(record => record.id === 'before-upgrade')?.audio.size).toBe(9);
    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('local-transcriber', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(upgraded.objectStoreNames.contains('recordingChunks')).toBe(true);
    upgraded.close();
  });
});
