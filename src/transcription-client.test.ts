import { describe, expect, it, vi } from 'vitest';
import { TranscriptionClient, type WorkerLike } from './transcription-client';

type WorkerMessage = { type: string; id?: number; model?: string; audio?: Float32Array };

class FakeWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  sent: WorkerMessage[] = [];
  terminate = vi.fn();

  postMessage(message: WorkerMessage) {
    this.sent.push(message);
    queueMicrotask(() => {
      if (message.type === 'initialize') {
        this.onmessage?.({ data: { id: message.id, type: 'progress', progress: { phase: 'checking', detail: 'checking' } } } as MessageEvent);
        this.onmessage?.({ data: { id: message.id, type: 'ready' } } as MessageEvent);
      } else if (message.type === 'transcribe') {
        this.onmessage?.({ data: { id: message.id, type: 'result', result: { text: 'готово', segments: [], diarization: 'unavailable' } } } as MessageEvent);
      }
    });
  }
}

 describe('TranscriptionClient', () => {
  it('initializes a selected model once and reuses its worker for subsequent requests', async () => {
    const worker = new FakeWorker();
    const factory = vi.fn(() => worker);
    const client = new TranscriptionClient(factory);

    await Promise.all([client.initialize('gigaam-v3-ctc'), client.initialize('gigaam-v3-ctc')]);
    const first = await client.transcribe(new Float32Array([0.1]));
    const second = await client.transcribe(new Float32Array([0.2]));

    expect(factory).toHaveBeenCalledTimes(1);
    expect(worker.sent.filter(message => message.type === 'initialize')).toHaveLength(1);
    expect(worker.sent.filter(message => message.type === 'transcribe')).toHaveLength(2);
    expect(first.text).toBe('готово');
    expect(second.text).toBe('готово');
  });

  it('notifies every caller that joined an in-flight initialization', async () => {
    const worker = new FakeWorker();
    const client = new TranscriptionClient(() => worker);
    const firstProgress = vi.fn();
    const secondProgress = vi.fn();
    await Promise.all([
      client.initialize('gigaam-v3-ctc', firstProgress),
      client.initialize('gigaam-v3-ctc', secondProgress),
    ]);
    expect(firstProgress).toHaveBeenCalled();
    expect(secondProgress).toHaveBeenCalled();
  });

  it('replaces the worker when the user changes the model', async () => {
    const workers: FakeWorker[] = [];
    const client = new TranscriptionClient(() => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    });

    await client.initialize('gigaam-v3-ctc');
    await client.initialize('Xenova/whisper-small');

    expect(workers).toHaveLength(2);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(workers[1].sent.filter(message => message.type === 'initialize')).toHaveLength(1);
  });

  it('rejects transcription before model initialization', async () => {
    const client = new TranscriptionClient(() => new FakeWorker());
    await expect(client.transcribe(new Float32Array([0.1]))).rejects.toThrow(/ещё не готова/i);
  });
});
