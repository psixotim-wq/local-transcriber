export type TranscriptSegment = { text: string; start: number; end: number; speaker: string | null };
export type TranscriptionResult = { text: string; segments: TranscriptSegment[]; diarization: 'available' | 'unavailable' };
export type TranscriptionProgress =
  | { phase: 'checking'; detail: string }
  | { phase: 'downloading'; loaded: number; total?: number }
  | { phase: 'initializing'; detail: string }
  | { phase: 'transcribing'; progress: number };

type WorkerResponse = {
  id?: number;
  type: 'progress' | 'ready' | 'result' | 'error';
  progress?: TranscriptionProgress;
  result?: TranscriptionResult;
  message?: string;
};

export interface WorkerLike {
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: any, transfer?: Transferable[]): void;
  terminate(): void;
}

type PendingRequest = {
  resolve: (value: TranscriptionResult | void) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: TranscriptionProgress) => void;
  signal?: AbortSignal;
  abort?: () => void;
};

type WorkerFactory = () => WorkerLike;

/** Keeps the selected ASR runtime alive in one worker until the model changes or the worker fails. */
export class TranscriptionClient {
  private worker: WorkerLike | null = null;
  private model: string | null = null;
  private readyModel: string | null = null;
  private initialization: Promise<void> | null = null;
  private initializationListeners = new Set<(progress: TranscriptionProgress) => void>();
  private requestId = 0;
  private pending = new Map<number, PendingRequest>();

  constructor(private readonly createWorker: WorkerFactory) {}

  initialize(model: string, onProgress?: (progress: TranscriptionProgress) => void): Promise<void> {
    if (this.readyModel === model && this.worker) return Promise.resolve();
    if (this.model === model && this.initialization) {
      if (onProgress) this.initializationListeners.add(onProgress);
      return this.initialization;
    }

    this.reset(new Error('Модель переключена'));
    if (onProgress) this.initializationListeners.add(onProgress);
    const worker = this.createWorker();
    this.worker = worker;
    this.model = model;
    worker.onmessage = event => this.handleMessage(event.data);
    worker.onerror = event => this.reset(new Error(event.message || 'Ошибка worker распознавания'));
    worker.onmessageerror = () => this.reset(new Error('Не удалось прочитать ответ worker распознавания'));

    const id = ++this.requestId;
    const initialization = new Promise<void>((resolve, reject) => {
      this.pending.set(id, {
        resolve: () => resolve(), reject,
        onProgress: progress => { for (const listener of this.initializationListeners) { try { listener(progress); } catch { /* UI callbacks must not block model startup. */ } } },
      });
      try { worker.postMessage({ id, type: 'initialize', model }); }
      catch (error) { this.pending.delete(id); reject(error instanceof Error ? error : new Error(String(error))); }
    });
    this.initialization = initialization.then(() => {
      if (this.worker === worker) {
        this.readyModel = model;
        this.initialization = null;
        this.initializationListeners.clear();
      }
    }).catch(error => {
      if (this.worker === worker) this.reset(error instanceof Error ? error : new Error(String(error)));
      throw error;
    });
    return this.initialization;
  }

  transcribe(audio: Float32Array, options: { onProgress?: (progress: TranscriptionProgress) => void; signal?: AbortSignal; diarize?: boolean; speakerSession?: string } = {}): Promise<TranscriptionResult> {
    if (!this.worker || !this.model || this.readyModel !== this.model) {
      return Promise.reject(new Error('Модель распознавания ещё не готова'));
    }
    if (options.signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    const id = ++this.requestId;
    return new Promise<TranscriptionResult>((resolve, reject) => {
      const abort = () => {
        this.reset(new DOMException('Aborted', 'AbortError'));
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      this.pending.set(id, {
        resolve: value => resolve(value as TranscriptionResult),
        reject,
        onProgress: options.onProgress,
        signal: options.signal,
        abort,
      });
      try { this.worker!.postMessage({ id, type: 'transcribe', audio, diarize: options.diarize ?? true, speakerSession: options.speakerSession }, [audio.buffer]); }
      catch (error) { this.settle(id, error instanceof Error ? error : new Error(String(error))); }
    });
  }

  endSpeakerSession(speakerSession: string) { try { this.worker?.postMessage({ id: 0, type: 'end-speakers', speakerSession }); } catch { /* worker stopped */ } }

  private handleMessage(message: WorkerResponse): void {
    if (message.id == null) return;
    const request = this.pending.get(message.id);
    if (!request) return;
    if (message.type === 'progress') {
      if (message.progress) { try { request.onProgress?.(message.progress); } catch { /* UI callbacks must not block model startup. */ } }
      return;
    }
    if (message.type === 'ready') { this.settle(message.id); return; }
    if (message.type === 'result' && message.result) { this.settle(message.id, undefined, message.result); return; }
    if (message.type === 'error') this.settle(message.id, new Error(message.message || 'Ошибка распознавания'));
  }

  private settle(id: number, error?: Error, result?: TranscriptionResult): void {
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    if (request.abort) request.signal?.removeEventListener('abort', request.abort);
    if (error) request.reject(error);
    else request.resolve(result);
  }

  private reset(error: Error): void {
    const worker = this.worker;
    this.worker = null;
    this.model = null;
    this.readyModel = null;
    this.initialization = null;
    this.initializationListeners.clear();
    worker?.terminate();
    for (const [id, request] of this.pending) {
      this.pending.delete(id);
      if (request.abort) request.signal?.removeEventListener('abort', request.abort);
      request.reject(error);
    }
  }
}
