import type { LocalProject } from './projects';
import type { Recording } from './storage';

// SHA-256 via WebCrypto buffers each entire file; these are input limits, not a peak-memory guarantee.
const MAX_FILE = 100 * 1024 * 1024;
const MAX_TOTAL = 200 * 1024 * 1024;
const MAX_RECORDINGS = 100;
type Writer = { write(data: Blob): Promise<void>; close(): Promise<void>; abort(): Promise<void> };
type FileHandle = { getFile(): Promise<File>; createWritable(): Promise<Writer> };
export type ExportDirectory = { getDirectoryHandle(name: string, options?: {create?: boolean}): Promise<ExportDirectory>; getFileHandle(name: string, options?: {create?: boolean}): Promise<FileHandle>; removeEntry?(name: string): Promise<void> };
async function absent(get: () => Promise<unknown>) {
  try { await get(); } catch (e) { if (e instanceof DOMException && e.name === 'NotFoundError') return; throw e; }
  throw new Error('Имя уже существует; экспорт отменён без намеренной перезаписи');
}
async function hash(blob: Blob): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}
async function writeVerified(dir: ExportDirectory, name: string, blob: Blob) {
  const sha256 = await hash(blob);
  await absent(() => dir.getFileHandle(name));
  const handle = await dir.getFileHandle(name, { create: true });
  const writer = await handle.createWritable();
  try { await writer.write(blob); await writer.close(); } catch (e) { await writer.abort().catch(() => {}); throw e; }
  const saved = await handle.getFile();
  if (saved.size !== blob.size || await hash(saved) !== sha256) throw new Error(`Проверка файла ${name} не прошла`);
  return { name, size: blob.size, sha256 };
}

/** Fresh random names reduce collisions; check/create is NOT exclusive or atomic in File System Access API. */
export async function exportMultiProject(root: ExportDirectory, project: LocalProject, recordings: Recording[]): Promise<string> {
  if (project.recordingIds.length > MAX_RECORDINGS) throw new Error('Не более 100 записей в экспорте');
  const selected = project.recordingIds.map(id => {
    const r = recordings.find(item => item.id === id);
    if (!r) throw new Error(`Запись недоступна: ${id}`);
    if (r.incomplete) throw new Error(`Незавершённая запись: ${id}`);
    return r;
  });
  const prepared = selected.map(r => ({ recording: r, text: new Blob([JSON.stringify({segments:r.segments}, null, 2)], {type:'application/json'}) }));
  let total = 0;
  for (const {recording, text} of prepared) {
    if (!(recording.audio instanceof Blob)) throw new Error(`Аудио недоступно: ${recording.id}`);
    if (recording.audio.size > MAX_FILE || text.size > MAX_FILE) throw new Error('Файл превышает 100 МиБ');
    total += recording.audio.size + text.size;
  }
  if (total > MAX_TOTAL) throw new Error('Общий размер превышает 200 МиБ');
  const name = `project-${crypto.randomUUID()}`;
  await absent(() => root.getDirectoryHandle(name));
  const dir = await root.getDirectoryHandle(name, {create:true});
  try {
    const entries = [];
    for (let i = 0; i < prepared.length; i++) {
      const {recording, text} = prepared[i]; const base = `recording-${String(i + 1).padStart(4, '0')}`;
      const audio = await writeVerified(dir, `${base}.audio`, recording.audio);
      const transcript = await writeVerified(dir, `${base}.json`, text);
      entries.push({id:recording.id, title:recording.title, createdAt:recording.createdAt, audio:{...audio, type:recording.audio.type}, transcript});
    }
    const manifest = new Blob([JSON.stringify({format:'local-transcriber-multi-project', version:1, project, recordings:entries}, null, 2)], {type:'application/json'});
    if (manifest.size > MAX_FILE) throw new Error('Манифест превышает 100 МиБ');
    try { await writeVerified(dir, 'manifest.json', manifest); } catch (e) { await dir.removeEntry?.('manifest.json').catch(() => {}); throw e; }
    return name;
  } catch (e) { throw new Error(`Экспорт не завершён; частичная папка ${name} может остаться. ${e instanceof Error ? e.message : String(e)}`); }
}
