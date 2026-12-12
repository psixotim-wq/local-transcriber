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
});
