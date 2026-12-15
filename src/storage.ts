export interface Segment { id: string; speaker: string; text: string; start?: number; end?: number }
export interface Recording { id: string; title: string; createdAt: number; audio: Blob; segments: Segment[]; /** True only while audio capture has not been finalized. */ incomplete?: boolean }
export function openLocalDatabase(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('local-transcriber', 2);
  let settled = false;
  const fail = (error: Error | DOMException) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(error);
  };
  const timer = setTimeout(() => fail(new Error('Превышено время открытия IndexedDB')), 10000);
  request.onblocked = () => fail(new Error('Открытие IndexedDB заблокировано другим подключением'));
  request.onupgradeneeded = () => {
    if (settled) { request.transaction?.abort(); return; }
    const database = request.result;
    if (!database.objectStoreNames.contains('recordings')) database.createObjectStore('recordings', { keyPath: 'id' });
    if (!database.objectStoreNames.contains('recordingChunks')) database.createObjectStore('recordingChunks', { keyPath: ['recordingId', 'sequence'] });
  };
  request.onsuccess = () => {
    if (settled) { request.result.close(); return; }
    settled = true;
    clearTimeout(timer);
    resolve(request.result);
  };
  request.onerror = () => fail(request.error ?? new Error('Не удалось открыть IndexedDB'));
  });
}
const db = openLocalDatabase;
export async function saveRecording(recording: Recording): Promise<IDBValidKey> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction('recordings', 'readwrite');
    const store = tx.objectStore('recordings');
    const existing = store.get(recording.id);
    let result: IDBValidKey;
    let validationError: Error | undefined;
    existing.onsuccess = () => {
      if (recording.incomplete && existing.result?.incomplete === false) {
        validationError = new Error('Нельзя заменить завершённую запись устаревшим снимком');
        tx.abort();
        return;
      }
      const request = store.put(recording);
      request.onsuccess = () => { result = request.result; };
    };
    tx.oncomplete = () => { database.close(); resolve(result); };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(validationError ?? tx.error ?? new Error('Транзакция отменена')); };
  });
}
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

function hasChunkGap(chunks: StoredChunk[]): boolean {
  return chunks.some((chunk, index) => chunk.sequence !== index);
}

export async function saveRecordingChunk(recording: Recording, sequence: number, blob: Blob): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['recordings', 'recordingChunks'], 'readwrite');
    const recordings = tx.objectStore('recordings');
    const existing = recordings.get(recording.id);
    let validationError: Error | undefined;
    let duplicate: StoredChunk | undefined;
    existing.onsuccess = () => {
      if (existing.result?.incomplete === false) {
        validationError = new Error('Нельзя добавить фрагмент к завершённой записи');
        tx.abort();
        return;
      }
      const chunks = tx.objectStore('recordingChunks');
      const prior = chunks.get([recording.id, sequence]);
      prior.onsuccess = () => {
        if (prior.result) { duplicate = prior.result as StoredChunk; return; }
        recordings.put({ ...recording, audio: new Blob(), incomplete: true });
        chunks.add({ recordingId: recording.id, sequence, blob } satisfies StoredChunk);
      };
    };
    tx.oncomplete = () => {
      database.close();
      if (!duplicate) { resolve(); return; }
      const priorBlob = duplicate.blob;
      if (priorBlob.size !== blob.size || priorBlob.type !== blob.type) {
        reject(new Error('Конфликт повторного фрагмента аудиозаписи')); return;
      }
      Promise.all([priorBlob.arrayBuffer(), blob.arrayBuffer()]).then(([a, b]) => {
        const first = new Uint8Array(a), second = new Uint8Array(b);
        if (first.every((value, index) => value === second[index])) resolve();
        else reject(new Error('Конфликт повторного фрагмента аудиозаписи'));
      }, reject);
    };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(validationError ?? tx.error ?? new Error('Транзакция отменена')); };
  });
}

export async function finalizeRecording(recording: Recording): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['recordings', 'recordingChunks'], 'readwrite');
    const chunks = tx.objectStore('recordingChunks');
    const range = IDBKeyRange.bound([recording.id, 0], [recording.id, Number.MAX_SAFE_INTEGER]);
    const request = chunks.getAll(range);
    let validationError: Error | undefined;
    request.onsuccess = () => {
      const stored = (request.result as StoredChunk[]).sort((a, b) => a.sequence - b.sequence);
      if (hasChunkGap(stored)) {
        validationError = new Error('Пропущен фрагмент аудиозаписи');
        tx.abort();
        return;
      }
      const size = stored.reduce((sum, chunk) => sum + chunk.blob.size, 0);
      if (stored.length && size !== recording.audio.size) {
        validationError = new Error('Аудио финального снимка не совпадает с сохранёнными фрагментами');
        tx.abort();
        return;
      }
      // The committed chunks, not a potentially stale snapshot, are authoritative.
      const audio = stored.length ? new Blob(stored.map(chunk => chunk.blob), { type: stored.find(chunk => chunk.blob.type)?.blob.type || recording.audio.type || 'audio/webm' }) : recording.audio;
      tx.objectStore('recordings').put({ ...recording, audio, incomplete: false });
      chunks.delete(range);
    };
    tx.oncomplete = () => { database.close(); resolve(); };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(validationError ?? tx.error ?? new Error('Транзакция отменена')); };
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
      if (hasChunkGap(chunks)) {
        reject(new Error('Пропущен фрагмент аудиозаписи'));
        return;
      }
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

/** Saves the supplied edited recording without audio and removes its chunks in one transaction. */
export async function deleteRecordingAudio(recording: Recording): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['recordings', 'recordingChunks'], 'readwrite');
    const recordings = tx.objectStore('recordings');
    const existing = recordings.get(recording.id);
    let validationError: Error | undefined;
    existing.onsuccess = () => {
      if (recording.incomplete && existing.result?.incomplete === false) {
        validationError = new Error('Нельзя заменить завершённую запись устаревшим снимком');
        tx.abort();
        return;
      }
      recordings.put({ ...recording, audio: new Blob() });
      tx.objectStore('recordingChunks').delete(IDBKeyRange.bound([recording.id, 0], [recording.id, Number.MAX_SAFE_INTEGER]));
    };
    tx.oncomplete = () => { database.close(); resolve(); };
    tx.onerror = () => { database.close(); reject(tx.error); };
    tx.onabort = () => { database.close(); reject(validationError ?? tx.error ?? new Error('Транзакция отменена')); };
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
