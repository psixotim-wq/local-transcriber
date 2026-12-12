import { describe, expect, it } from 'vitest';
import { saveProjectInDirectory, listDirectoryProjects } from './project-folder';

function folder(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  return {
    name: 'Тест', files,
    async *values() { for (const [name, text] of files) yield {kind:'file' as const,name,async getFile(){return new File([text],name)}}; },
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      if (!files.has(name)) files.set(name, '');
      return { async getFile(){return new File([files.get(name)!],name)}, async createWritable(){return {async write(value: string){files.set(name,value)},async close(){},async abort(){}}} };
    },
  };
}

describe('project folder', () => {
  it('creates a new file without overwriting existing projects', async () => {
    const dir = folder({'запись.psixotim.json':'old'});
    const name = await saveProjectInDirectory(dir, 'запись', '{"test":1}');
    expect(name).toMatch(/^запись-[a-f0-9-]+\.psixotim\.json$/);
    expect(dir.files.get('запись.psixotim.json')).toBe('old');
    expect(dir.files.get(name)).toBe('{"test":1}');
  });
  it('lists only project files and ignores directories and other files', async () => {
    const dir=folder({'а.psixotim.json':'{}','b.txt':'text','б.psixotim.json':'{}'});
    expect((await listDirectoryProjects(dir)).map(x=>x.name).sort()).toEqual(['а.psixotim.json','б.psixotim.json']);
  });
  it('does not allow unsafe path characters in project filenames', async () => {
    const dir=folder();
    expect(await saveProjectInDirectory(dir, '../a\\b:*?', '{}')).not.toMatch(/[\\/:*?]/);
  });
});
