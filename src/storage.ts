export interface Segment { id: string; speaker: string; text: string; start?: number; end?: number }
export interface Recording { id: string; title: string; createdAt: number; audio: Blob; segments: Segment[]; /** True only while audio capture has not been finalized. */ incomplete?: boolean }
const db = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('local-transcriber', 2);
  request.onupgradeneeded = () => {
    const database = request.result;
    if (!database.objectStoreNames.contains('recordings')) database.createObjectStore('recordings', { keyPath: 'id' });
    if (!database.objectStoreNames.contains('recordingChunks')) database.createObjectStore('recordingChunks', { keyPath: ['recordingId', 'sequence'] });
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function transaction<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction('recordings', mode);
    const request = operation(tx.objectStore('recordings'));
    tx.oncomplete = () => { database.close(); resolve(request.result); };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(tx.error ?? new Error('Транзакция отменена')); };
  });
}
export const saveRecording = (recording: Recording) => transaction('readwrite', store => store.put(recording));
export async function listRecordings(): Promise<Recording[]> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['recordings', 'recordingChunks'], 'readonly');
    const recordingsRequest = tx.objectStore('recordings').getAll();
    const chunksRequest = tx.objectStore('recordingChunks').getAll();
    tx.oncomplete = () => {
      database.close();
      const recordings = recordingsRequest.result as Recording[];
      const groups = new Map<string, Blob[]>();
      for (const chunk of chunksRequest.result as StoredChunk[]) {
        const group = groups.get(chunk.recordingId) ?? [];
        group.push(chunk.blob); groups.set(chunk.recordingId, group);
      }
      resolve(recordings.map(recording => {
        const parts = groups.get(recording.id);
        return parts?.length ? { ...recording, audio: new Blob(parts, { type: parts.find(x => x.type)?.type || 'audio/webm' }) } : recording;
      }));
    };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(tx.error ?? new Error('Транзакция отменена')); };
  });
}

type StoredChunk = { recordingId: string; sequence: number; blob: Blob };

export async function saveRecordingChunk(recording: Recording, sequence: number, blob: Blob): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['recordings', 'recordingChunks'], 'readwrite');
    tx.objectStore('recordings').put({ ...recording, audio: new Blob(), incomplete: true });
    tx.objectStore('recordingChunks').put({ recordingId: recording.id, sequence, blob } satisfies StoredChunk);
    tx.oncomplete = () => { database.close(); resolve(); };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(tx.error ?? new Error('Транзакция отменена')); };
  });
}

export async function finalizeRecording(recording: Recording): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['recordings', 'recordingChunks'], 'readwrite');
    tx.objectStore('recordings').put({ ...recording, incomplete: false });
    tx.objectStore('recordingChunks').delete(IDBKeyRange.bound([recording.id, 0], [recording.id, Number.MAX_SAFE_INTEGER]));
    tx.oncomplete = () => { database.close(); resolve(); };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(tx.error ?? new Error('Транзакция отменена')); };
  });
}

export async function getRecordingAudio(id: string): Promise<Blob> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction('recordingChunks', 'readonly');
    const request = tx.objectStore('recordingChunks').getAll(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    tx.oncomplete = () => {
      database.close();
      const chunks = (request.result as StoredChunk[]).sort((a, b) => a.sequence - b.sequence);
      resolve(new Blob(chunks.map(chunk => chunk.blob), { type: chunks.find(chunk => chunk.blob.type)?.blob.type || 'audio/webm' }));
    };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(tx.error ?? new Error('Транзакция отменена')); };
  });
}

export async function deleteRecording(id: string): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['recordings', 'recordingChunks'], 'readwrite');
    tx.objectStore('recordings').delete(id);
    tx.objectStore('recordingChunks').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    tx.oncomplete = () => { database.close(); resolve(); };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(tx.error ?? new Error('Транзакция отменена')); };
  });
}

export async function clearRecordingChunks(id: string): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction('recordingChunks', 'readwrite');
    tx.objectStore('recordingChunks').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    tx.oncomplete = () => { database.close(); resolve(); };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(tx.error ?? new Error('Транзакция отменена')); };
  });
}
