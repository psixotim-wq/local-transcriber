import type { Segment } from './storage';

export function numberSpeakers(segments: readonly Pick<Segment, 'speaker'>[]): number[] {
  const numbers = new Map<string, number>();
  return segments.map(({ speaker }) => {
    const key = speaker.trim() || 'Неизвестный спикер';
    let number = numbers.get(key);
    if (number === undefined) { number = numbers.size + 1; numbers.set(key, number); }
    return number;
  });
}

export function formatTranscriptText(segments: readonly Segment[]): string {
  const numbers = numberSpeakers(segments);
  return segments.map((segment, index) => {
    const timestamp = segment.start == null ? '' : ` [${Math.floor(segment.start / 60)}:${String(Math.floor(segment.start % 60)).padStart(2, '0')}]`;
    return `Спикер ${numbers[index]} — ${segment.speaker}${timestamp}: ${segment.text}`;
  }).join('\n\n');
}

/** Rename the selected segment, or every segment with the same exact speaker name. */
export function renameSpeaker<T extends Segment>(segments: readonly T[], segmentId: string, name: string, scope: 'one' | 'all'): T[] {
  if (!name.trim()) throw new Error('Speaker name cannot be empty');
  const selected = segments.find(segment => segment.id === segmentId);
  return segments.map(segment => selected && (scope === 'all' ? segment.speaker === selected.speaker : segment === selected) ? { ...segment, speaker: name } : segment);
}
