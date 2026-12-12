export type EmergencyAudioStatus = {
  kind: 'healthy' | 'degraded' | 'overflow';
  error?: Error;
  retainedBytes: number;
  savedChunks: number;
  retainedChunks: number;
};

/** The caller must stop capture and keep the rejected Blob if append throws. */
export class AudioBufferFullError extends Error {
  constructor() { super('Аварийная память заполнена: остановите запись и экспортируйте аудио до закрытия страницы'); this.name = 'AudioBufferFullError'; }
}

/**
 * Call append sequentially and await it before accepting another chunk. A rejected
 * append never takes ownership of the Blob: the caller must stop capture and preserve it.
 * loadPrefix must return exactly the committed chunks, in sequence, without gaps.
 * Memory is volatile; export before closing/reloading the page.
 */
export class EmergencyAudioBuffer {
  private readonly maxBytes: number;
  private readonly save: (sequence: number, blob: Blob) => Promise<void>;
  private readonly loadPrefix: () => Promise<Blob[]>;
  private retained: Blob[] = [];
  private saved = 0;
  private bytes = 0;
  private failure?: Error;
  private overflow = false;
  private busy = false;

  constructor(options: { maxBytes: number; save: (sequence: number, blob: Blob) => Promise<void>; loadPrefix: () => Promise<Blob[]> }) {
    if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 1) throw new RangeError('maxBytes must be a positive safe integer');
    this.maxBytes = options.maxBytes;
    this.save = options.save;
    this.loadPrefix = options.loadPrefix;
  }

  get status(): EmergencyAudioStatus {
    return { kind: this.overflow ? 'overflow' : this.failure ? 'degraded' : 'healthy', error: this.failure, retainedBytes: this.bytes, savedChunks: this.saved, retainedChunks: this.retained.length };
  }

  async append(blob: Blob): Promise<void> {
    if (this.busy) throw new Error('Ожидайте завершения предыдущей операции; сохраните текущий фрагмент');
    if (this.overflow) throw new AudioBufferFullError();
    // Reserve capacity before the write: even an asynchronous failure must not lose this Blob.
    if (blob.size > this.maxBytes - this.bytes) {
      this.overflow = true;
      throw new AudioBufferFullError();
    }
    this.busy = true;
    try {
      if (!this.failure) {
        try {
          await this.save(this.saved, blob);
          this.saved++;
          return;
        } catch (error) {
          this.failure = error instanceof Error ? error : new Error(String(error));
        }
      }
      this.retained.push(blob);
      this.bytes += blob.size;
    } finally { this.busy = false; }
  }

  // On overflow the caller must immediately stop capture; retain every already
  // delivered event, including the final stop event, even beyond the soft limit.
  async appendOrRetainOverflow(blob: Blob): Promise<void> {
    try { await this.append(blob); }
    catch (error) {
      if (!(error instanceof AudioBufferFullError)) throw error;
      this.retained.push(blob);
      this.bytes += blob.size;
    }
  }

  async export(): Promise<Blob> {
    if (this.busy) throw new Error('Дождитесь завершения записи фрагмента перед экспортом');
    this.busy = true;
    try {
      const prefix = this.saved ? await this.loadPrefix() : [];
      if (prefix.length !== this.saved) throw new Error('Неполный сохранённый префикс: экспорт отменён');
      const parts = [...prefix, ...this.retained];
      return new Blob(parts, { type: parts.find(part => part.type)?.type || 'audio/webm' });
    } finally { this.busy = false; }
  }
}

/** Reads the actual committed prefix from the existing local-transcriber store. */
export async function loadCommittedAudioChunks(recordingId: string): Promise<Blob[]> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('local-transcriber', 2);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Не удалось открыть IndexedDB'));
    request.onupgradeneeded = () => { request.transaction?.abort(); };
    request.onblocked = () => reject(new Error('Открытие IndexedDB заблокировано'));
  });
  try {
    return await new Promise<Blob[]>((resolve, reject) => {
      const tx = database.transaction('recordingChunks', 'readonly');
      const request = tx.objectStore('recordingChunks').getAll(IDBKeyRange.bound([recordingId, 0], [recordingId, Number.MAX_SAFE_INTEGER]));
      tx.oncomplete = () => {
        const rows = request.result as { sequence: number; blob: Blob }[];
        rows.sort((a, b) => a.sequence - b.sequence);
        if (rows.some((row, i) => row.sequence !== i || !(row.blob instanceof Blob))) reject(new Error('В сохранённых фрагментах есть пропуск или повреждение'));
        else resolve(rows.map(row => row.blob));
      };
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Не удалось прочитать фрагменты'));
    });
  } finally { database.close(); }
}
