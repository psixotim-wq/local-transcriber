import type { Segment } from './storage';

/** Rename the selected segment, or every segment with the same exact speaker name. */
export function renameSpeaker<T extends Segment>(segments: readonly T[], segmentId: string, name: string, scope: 'one' | 'all'): T[] {
  if (!name.trim()) throw new Error('Speaker name cannot be empty');
  const selected = segments.find(segment => segment.id === segmentId);
  return segments.map(segment => selected && (scope === 'all' ? segment.speaker === selected.speaker : segment === selected) ? { ...segment, speaker: name } : segment);
}
