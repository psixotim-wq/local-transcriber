import { describe, expect, it } from 'vitest';
import { DEFAULT_MODEL, modelName } from './model-choice';

describe('production model selection', () => {
  it('defaults to GigaAM and identifies the explicit Whisper alternative', () => {
    expect(DEFAULT_MODEL).toBe('gigaam-v3-ctc');
    expect(modelName('Xenova/whisper-small')).toContain('Whisper');
  });
});
