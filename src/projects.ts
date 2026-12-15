export interface LocalProject { id: string; name: string; recordingIds: string[]; createdAt: number; updatedAt: number }

function openProjects(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('local-transcriber-projects', 1);
    let settled = false;
    const fail = (error: Error | DOMException) => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } };
    const timer = setTimeout(() => fail(new Error('Превышено время открытия проектов')), 10000);
    request.onblocked = () => fail(new Error('База проектов заблокирована'));
    request.onupgradeneeded = () => { if (settled) { request.transaction?.abort(); return; } if (!request.result.objectStoreNames.contains('projects')) request.result.createObjectStore('projects', { keyPath: 'id' }); };
    request.onerror = () => fail(request.error ?? new Error('Не удалось открыть проекты'));
    request.onsuccess = () => { if (settled) { request.result.close(); return; } settled = true; clearTimeout(timer); resolve(request.result); };
  });
}

export async function listProjects(): Promise<LocalProject[]> {
  const db = await openProjects();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('projects', 'readonly'); const request = tx.objectStore('projects').getAll();
    tx.oncomplete = () => { db.close(); resolve(request.result as LocalProject[]); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error('Чтение проектов отменено')); };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error('Ошибка чтения проектов')); };
  });
}

export async function createProject(name: string): Promise<LocalProject> {
  name = name.trim(); if (!name) throw new Error('Введите название проекта');
  const now = Date.now(); const project: LocalProject = { id: crypto.randomUUID(), name, recordingIds: [], createdAt: now, updatedAt: now };
  const db = await openProjects();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('projects', 'readwrite'); tx.objectStore('projects').add(project);
    tx.oncomplete = () => { db.close(); resolve(project); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error('Создание проекта отменено')); };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error('Ошибка создания проекта')); };
  });
}

export async function renameProject(id: string, name: string): Promise<void> {
  name = name.trim();
  if (!id || !name) throw new Error('Введите название проекта');
  const db = await openProjects();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('projects', 'readwrite');
    const store = tx.objectStore('projects');
    const request = store.get(id);
    let error: Error | undefined;
    request.onsuccess = () => {
      const project = request.result as LocalProject | undefined;
      if (!project) { error = new Error('Проект не найден'); tx.abort(); return; }
      store.put({ ...project, name, updatedAt: Date.now() });
    };
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onabort = () => { db.close(); reject(error ?? tx.error ?? new Error('Переименование отменено')); };
    tx.onerror = () => { db.close(); reject(error ?? tx.error ?? new Error('Ошибка переименования')); };
  });
}

async function changeLink(id: string, recordingId: string, add: boolean): Promise<void> {
  if (!id || !recordingId) throw new Error('Не указан идентификатор');
  const db = await openProjects();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('projects', 'readwrite'); const store = tx.objectStore('projects'); const request = store.get(id);
    let error: Error | undefined;
    request.onsuccess = () => {
      const project = request.result as LocalProject | undefined;
      if (!project) { error = new Error('Проект не найден'); tx.abort(); return; }
      const ids = add ? (project.recordingIds.includes(recordingId) ? project.recordingIds : [...project.recordingIds, recordingId]) : project.recordingIds.filter(x => x !== recordingId);
      store.put({ ...project, recordingIds: ids, updatedAt: Date.now() });
    };
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onabort = () => { db.close(); reject(error ?? tx.error ?? new Error('Изменение проекта отменено')); };
    tx.onerror = () => { db.close(); reject(error ?? tx.error ?? new Error('Ошибка изменения проекта')); };
  });
}
export const addRecordingToProject = (projectId: string, recordingId: string) => changeLink(projectId, recordingId, true);
export const removeRecordingFromProject = (projectId: string, recordingId: string) => changeLink(projectId, recordingId, false);
