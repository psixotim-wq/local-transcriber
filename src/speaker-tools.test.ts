import { describe, expect, it } from 'vitest';
import { formatTranscriptText, numberSpeakers, renameSpeaker } from './speaker-tools';

const segments = [
  { id: '1', speaker: 'Аня', text: 'Привет', start: 0, end: 1 },
  { id: '2', speaker: 'Борис', text: 'Да', start: 1, end: 2 },
  { id: '3', speaker: 'Аня', text: 'Пока', start: 2, end: 3 },
];

describe('renameSpeaker', () => {
  it('renames only the selected segment without mutating the input', () => {
    const before = structuredClone(segments);
    const result = renameSpeaker(segments, '1', 'Мария', 'one');
    expect(result).toEqual([{ ...segments[0], speaker: 'Мария' }, segments[1], segments[2]]);
    expect(segments).toEqual(before);
  });

  it('renames all segments whose speaker exactly matches the selected segment', () => {
    const before = structuredClone(segments);
    const result = renameSpeaker(segments, '1', 'Мария', 'all');
    expect(result).toEqual([{ ...segments[0], speaker: 'Мария' }, segments[1], { ...segments[2], speaker: 'Мария' }]);
    expect(segments).toEqual(before);
  });

  it('leaves segments unchanged when the selected id does not exist', () => {
    expect(renameSpeaker(segments, 'missing', 'Мария', 'all')).toEqual(segments);
  });

  it('matches names exactly and preserves a nonempty replacement verbatim', () => {
    const items = [...segments, { id: '4', speaker: 'аня', text: 'другое' }];
    const result = renameSpeaker(items, '1', ' Мария ', 'all');
    expect(result.map(item => item.speaker)).toEqual([' Мария ', 'Борис', ' Мария ', 'аня']);
  });

  it.each(['', '  ', '\t\n'])('rejects an empty or whitespace-only name %j', name => {
    expect(() => renameSpeaker(segments, '1', name, 'all')).toThrow();
  });
});

it('assigns stable speaker numbers by first appearance and groups repeated names', () => {
  expect(numberSpeakers(segments)).toEqual([1, 2, 1]);
  expect(numberSpeakers([{ speaker: ' ' }, { speaker: 'Неизвестный спикер' }, { speaker: 'Лена' }])).toEqual([1, 1, 2]);
});

it('includes speaker number and editable name in exported transcript text', () => {
  expect(formatTranscriptText(segments)).toBe(
    'Спикер 1 — Аня [0:00]: Привет\n\nСпикер 2 — Борис [0:01]: Да\n\nСпикер 1 — Аня [0:02]: Пока',
  );
});
