export const DEFAULT_MODEL = 'gigaam-v3-ctc' as const;
export type ModelChoice = typeof DEFAULT_MODEL | 'Xenova/whisper-small';
export const modelName = (model: ModelChoice) => model === DEFAULT_MODEL ? 'GigaAM v3 CTC' : 'Whisper small';
