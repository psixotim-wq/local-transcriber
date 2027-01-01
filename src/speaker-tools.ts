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

/** Preserve transcript text exactly; never invent a timestamp when splitting by text position. */
export function splitSegmentAt(segments: readonly Segment[], id: string, at: number, newId: string, boundary?: number): Segment[] {
  const selected = segments.find(s => s.id === id);
  if (!selected || !Number.isInteger(at) || at <= 0 || at >= selected.text.length || !selected.text.slice(0, at).trim() || !selected.text.slice(at).trim() || segments.some(s => s.id === newId)) return [...segments];
  const used = new Set(segments.map(s => s.speaker));
  let n = used.size + 1; while (used.has(`Спикер ${n}`)) n++;
  const validBoundary = boundary != null && Number.isFinite(boundary) && selected.start != null && selected.end != null && boundary > selected.start && boundary < selected.end ? boundary : undefined;
  const left = { ...selected, text: selected.text.slice(0, at), end: validBoundary };
  const right = { ...selected, id: newId, text: selected.text.slice(at), speaker: `Спикер ${n}`, start: validBoundary };
  return segments.flatMap(s => s.id === id ? [left, right] : [s]);
}