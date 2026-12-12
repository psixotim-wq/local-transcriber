type Writable = { write(value: string): Promise<void>; close(): Promise<void>; abort?(): Promise<void> };
type ProjectFile = { name: string; kind: 'file'; getFile(): Promise<File> };
type FileHandle = { getFile(): Promise<File>; createWritable(): Promise<Writable> };
export type ProjectDirectory = {
  name: string;
  values(): AsyncIterable<{ kind: 'file' | 'directory'; name: string; getFile?: () => Promise<File> }>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandle>;
};

export function safeProjectName(title: string): string {
  return title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').trim().slice(0, 100) || 'project';
}

/** Use a fresh unpredictable name and refuse known collisions; never deliberately overwrite. */
export async function saveProjectInDirectory(directory: ProjectDirectory, title: string, json: string): Promise<string> {
  const name = `${safeProjectName(title)}-${crypto.randomUUID()}.psixotim.json`;
  try {
    await directory.getFileHandle(name);
    throw new Error('Такой файл уже существует; сохранение отменено.');
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
  }
  const handle = await directory.getFileHandle(name, { create: true });
  const writer = await handle.createWritable();
  try {
    await writer.write(json);
    await writer.close();
  } catch (error) { await writer.abort?.().catch(() => {}); throw error; }
  const saved = await handle.getFile();
  if (await saved.text() !== json) throw new Error(`Файл ${name} записан, но проверка содержимого не прошла; проверьте папку вручную.`);
  return name;
}

export async function listDirectoryProjects(directory: ProjectDirectory): Promise<ProjectFile[]> {
  const result: ProjectFile[] = [];
  for await (const entry of directory.values()) {
    if (entry.kind === 'file' && entry.name.endsWith('.psixotim.json') && entry.getFile) {
      result.push({ name: entry.name, kind: 'file', getFile: () => entry.getFile!() });
    }
  }
  return result.sort((a,b) => a.name.localeCompare(b.name, 'ru'));
}
