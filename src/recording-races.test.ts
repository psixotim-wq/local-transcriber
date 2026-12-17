import { describe, expect, it, vi } from 'vitest';
import { createLiveSession, waitForLiveStop } from './App';

it('lets the user explicitly finish saving audio without waiting for inference', async () => {
  const controller = new AbortController();
  const waiting = waitForLiveStop(new Promise<void>(() => {}), undefined, controller.signal);
  controller.abort();
  await expect(waiting).resolves.toBe(false);
});

it('waits for slow transcription rather than discarding the final segment', async () => {
  vi.useFakeTimers();
  try {
    const work = new Promise<void>(resolve => setTimeout(resolve, 31000));
    const waiting = waitForLiveStop(work);
    await vi.advanceTimersByTimeAsync(31000);
    await expect(waiting).resolves.toBe(true);
  } finally { vi.useRealTimers(); }
});

it('allows normal recognition more than three seconds before declaring a timeout', async () => {
  vi.useFakeTimers();
  try {
    const work = new Promise<void>(resolve => setTimeout(resolve, 4000));
    const waiting = waitForLiveStop(work);
    await vi.advanceTimersByTimeAsync(4000);
    await expect(waiting).resolves.toBe(true);
  } finally { vi.useRealTimers(); }
});

it('does not block audio finalization on stalled live inference', async () => {
  vi.useFakeTimers();
  try {
    const waiting = waitForLiveStop(new Promise<void>(() => {}), 100);
    await vi.advanceTimersByTimeAsync(100);
    await expect(waiting).resolves.toBe(false);
  } finally { vi.useRealTimers(); }
});

const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const audio = { samples: new Float32Array(1), sampleRate: 1, startSample: 0, endSample: 1 };

describe('live recording coordination', () => {
  it('waits for pending capture startup, stop flush, and recognition before finalizing', async () => {
    const startup = deferred<() => Promise<void>>();
    const recognition = deferred<void>();
    let emit!: (value: typeof audio) => void;
    const session = createLiveSession(callback => { emit = callback; return startup.promise; }, () => recognition.promise, () => {});
    let finished = false;
    const stopping = session.stop().then(() => { finished = true; });
    await Promise.resolve(); expect(finished).toBe(false);
    startup.resolve(async () => { emit(audio); });
    await new Promise(resolve => setTimeout(resolve, 0)); expect(finished).toBe(false);
    recognition.resolve(); await stopping; expect(finished).toBe(true);
  });
  it('bounds queued work and rejects late callbacks after stop', async () => {
    const pending = deferred<void>(); const work = vi.fn(() => pending.promise); const overflow = vi.fn();
    let emit!: (value: typeof audio) => void;
    const session = createLiveSession(async callback => { emit = callback; return async () => {}; }, work, overflow);
    await Promise.resolve();
    for (let i = 0; i < 20; i++) emit(audio);
    expect(overflow).toHaveBeenCalled();
    const stopped = session.stop(); pending.resolve(); await stopped;
    const count = work.mock.calls.length; emit(audio); await Promise.resolve();
    expect(work).toHaveBeenCalledTimes(count); expect(count).toBeLessThan(20);
  });

  it('reports the active fragment, waiting queue and contiguous recognized audio range', async () => {
    const firstStarted = deferred<void>(); const secondStarted = deferred<void>();
    const firstGate = deferred<void>(); const secondGate = deferred<void>();
    const states: Array<{ current: { startSeconds: number; endSeconds: number } | null; queuedSegments: number; pendingSegments: number; processedThroughSeconds: number }> = [];
    let emit!: (value: typeof audio) => void;
    const session = createLiveSession(
      async callback => { emit = callback; return async () => {}; },
      async segment => {
        if (segment.startSample === 0) { firstStarted.resolve(); await firstGate.promise; }
        else { secondStarted.resolve(); await secondGate.promise; }
      },
      () => {},
      () => {},
      state => states.push(state),
    );
    await Promise.resolve();
    emit(audio); emit({ ...audio, startSample: 1, endSample: 2 });
    await firstStarted.promise;
    expect(states.at(-1)).toMatchObject({ current: { startSeconds: 0, endSeconds: 1 }, queuedSegments: 1, pendingSegments: 2, processedThroughSeconds: 0 });
    firstGate.resolve();
    await secondStarted.promise;
    expect(states.at(-1)).toMatchObject({ current: { startSeconds: 1, endSeconds: 2 }, queuedSegments: 0, pendingSegments: 1, processedThroughSeconds: 1 });
    secondGate.resolve();
    await session.stop();
    expect(states.at(-1)).toMatchObject({ current: null, queuedSegments: 0, pendingSegments: 0, processedThroughSeconds: 2 });
  });

  it('does not mark intentionally cancelled inference as completed or failed', async () => {
    const states: Array<{ processedThroughSeconds: number; failedSegments: number; pendingSegments: number }> = [];
    let emit!: (value: typeof audio) => void;
    const session = createLiveSession(
      async callback => { emit = callback; return async () => {}; },
      async () => 'cancelled',
      () => {},
      () => {},
      state => states.push(state),
    );
    await Promise.resolve();
    emit(audio);
    await session.stop();
    expect(states.at(-1)).toMatchObject({ processedThroughSeconds: 0, failedSegments: 0, pendingSegments: 0 });
  });
});
