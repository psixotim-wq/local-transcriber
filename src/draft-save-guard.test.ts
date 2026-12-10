import { describe, expect, it } from 'vitest';
import { DraftSaveGuard } from './draft-save-guard';

describe('DraftSaveGuard', () => {
  it('does not mark a draft saved when it changes during persistence', async () => {
    const guard = new DraftSaveGuard();
    let finishWrite!: () => void;
    const inFlight = guard.save({ text: 'first version' }, () => new Promise<void>(resolve => { finishWrite = resolve; }));

    guard.markEdited();
    finishWrite();

    await expect(inFlight).resolves.toBe(false);
    await expect(guard.save({ text: 'latest version' }, async () => {})).resolves.toBe(true);
  });
});
