export interface Segment { id: string; speaker: string; text: string; start?: number; end?: number }
export interface Recording { id: string; title: string; createdAt: number; audio: Blob; segments: Segment[] }
const db = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('local-transcriber', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('recordings', { keyPath: 'id' });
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
export const listRecordings = () => transaction<Recording[]>('readonly', store => store.getAll());
export const deleteRecording = (id: string) => transaction('readwrite', store => store.delete(id));
