import { expect, it, vi } from 'vitest';
import { exportMultiProject } from './multi-project-export';

type MockDirectory = { name: string; files: Map<string, Blob>; dirs: Map<string, MockDirectory>; getDirectoryHandle(name: string, options?: {create?: boolean}): Promise<MockDirectory>; getFileHandle(name: string, options?: {create?: boolean}): Promise<{getFile(): Promise<File>; createWritable(): Promise<{write(v: Blob): Promise<void>; close(): Promise<void>; abort(): Promise<void>}>}> };
function directory(): MockDirectory {
  const files = new Map<string, Blob>(); const dirs = new Map<string, MockDirectory>();
  return {
    name: 'test', files, dirs,
    async getDirectoryHandle(name: string, options?: {create?: boolean}): Promise<ReturnType<typeof directory>> { if (!dirs.has(name)) { if (!options?.create) throw new DOMException('', 'NotFoundError'); dirs.set(name, directory()); } return dirs.get(name)!; },
    async getFileHandle(name: string, options?: {create?: boolean}) { if (!files.has(name)) { if (!options?.create) throw new DOMException('', 'NotFoundError'); files.set(name, new Blob()); } return { async getFile() { return new File([files.get(name)!], name); }, async createWritable() { let value = new Blob(); return { async write(v: Blob) { value = v; }, async close() { files.set(name, value); }, async abort() {} }; } }; },
  };
}
const project = { id: 'p', name: '../Project', recordingIds: ['a', 'b'], createdAt: 1, updatedAt: 2 };
const recordings = ['a', 'b'].map(id => ({ id, title: id, createdAt: 1, audio: new Blob([id], {type:'audio/webm'}), segments: [{id, speaker:'S', text:'text'}] }));
it('exports all recordings as verified files and a final manifest', async () => {
  const root = directory(); const name = await exportMultiProject(root, project, recordings);
  const dir = root.dirs.get(name)!; expect(dir.files.size).toBe(5);
  const manifest = JSON.parse(await dir.files.get('manifest.json')!.text());
  expect(manifest.recordings).toHaveLength(2); expect(manifest.project.name).toBe('../Project');
  expect(await dir.files.get(manifest.recordings[0].audio.name)!.text()).toBe('a');
});
it('refuses missing or incomplete originals before creating a directory', async () => {
  const root = directory(); await expect(exportMultiProject(root, project, recordings.slice(0, 1))).rejects.toThrow(/недоступна/i);
  await expect(exportMultiProject(root, project, [{...recordings[0], incomplete:true}, recordings[1]])).rejects.toThrow(/незаверш/i);
  expect(root.dirs.size).toBe(0);
});
it('refuses a known directory collision without altering it', async () => {
  const root = directory(); const id = '00000000-0000-4000-8000-000000000000'; const existing = await root.getDirectoryHandle(`project-${id}`, {create:true}); existing.files.set('keep', new Blob(['original']));
  const spy = vi.spyOn(crypto, 'randomUUID').mockReturnValue(id);
  try { await expect(exportMultiProject(root, project, recordings)).rejects.toThrow(/существует/); expect(await existing.files.get('keep')!.text()).toBe('original'); } finally { spy.mockRestore(); }
});
it('does not write a manifest after a file readback failure', async () => {
  const root = directory(); const child = directory(); const original = child.getFileHandle.bind(child);
  child.getFileHandle = async (name, options) => { const handle = await original(name, options); if (name.endsWith('.audio')) handle.getFile = async () => new File(['corrupt'], name); return handle; };
  root.getDirectoryHandle = async (_name, options) => { if (!options?.create) throw new DOMException('', 'NotFoundError'); return child; };
  await expect(exportMultiProject(root, project, recordings)).rejects.toThrow(/не завершён/); expect(child.files.has('manifest.json')).toBe(false);
});
