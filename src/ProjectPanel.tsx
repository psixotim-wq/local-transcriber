import { useEffect, useState } from 'react';
import { addRecordingToProject, createProject, listProjects, removeRecordingFromProject, renameProject, type LocalProject } from './projects';
import { listRecordings, type Recording } from './storage';
import { exportMultiProject, type ExportDirectory } from './multi-project-export';

export function ProjectPanel({ onOpen, disabled }: { onOpen: (recording: Recording) => void; disabled: boolean }) {
  const [projects, setProjects] = useState<LocalProject[]>([]);
  const [active, setActive] = useState(''); const [name, setName] = useState(''); const [recordingId, setRecordingId] = useState('');
  const [newName, setNewName] = useState('');
  const [exportStatus, setExportStatus] = useState('');
  const exportProjectFolder = async () => {
    const picker = (window as Window & {showDirectoryPicker?: (options: {mode: 'readwrite'}) => Promise<ExportDirectory>}).showDirectoryPicker;
    if (!picker) { setExportStatus('Выбор папки не поддерживается этим браузером.'); return; }
    setWorking(true); setExportStatus('Выберите папку…');
    try {
      const folder = await picker.call(window, {mode:'readwrite'});
      setExportStatus('Экспорт и проверка файлов…');
      const current = (await listProjects()).find(p => p.id === active);
      if (!current) throw new Error('Проект больше недоступен');
      const folderName = await exportMultiProject(folder, current, await listRecordings());
      setExportStatus(`Копия проверена: ${folderName}. Импорт многозаписного проекта пока не реализован.`);
    } catch (e) { setExportStatus(`Экспорт не завершён: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setWorking(false); }
  };
  const [recordings, setRecordings] = useState<Recording[] | null>(null); const [error, setError] = useState(''); const [working, setWorking] = useState(false);
  const reload = async () => { const [p, r] = await Promise.all([listProjects(), listRecordings()]); setProjects(p); setRecordings(r); };
  const perform = async (operation: () => Promise<void>) => {
    setWorking(true); setError('');
    try { await operation(); await reload(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); setRecordings(null); }
    finally { setWorking(false); }
  };
  useEffect(() => { void perform(async () => {}); }, []);
  const project = projects.find(p => p.id === active);
  return <section className="project-tools" aria-label="Локальные проекты">
    <strong>Локальные проекты</strong>
    <small>Проекты содержат ссылки на записи в этом браузере, не резервные копии.</small>
    <label>Название проекта<input aria-label="Название проекта" value={name} onChange={e => setName(e.target.value)} disabled={working || disabled}/></label>
    <button className="secondary" disabled={working || disabled || !name.trim()} onClick={() => void perform(async () => { const p = await createProject(name); setActive(p.id); setName(''); })}>Создать проект</button>
    <label>Проект<select aria-label="Локальный проект" value={active} onChange={e => setActive(e.target.value)} disabled={working || disabled}><option value="">Выберите проект</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <button className="secondary" disabled={working || disabled} onClick={() => void perform(async () => {})}>Обновить проекты и записи</button>
    {error && <p role="alert">Не удалось загрузить или изменить проект: {error}</p>}
    {project && recordings && <>
      <label>Новое название проекта<input aria-label="Новое название проекта" value={newName} onChange={e => setNewName(e.target.value)} disabled={working || disabled}/></label>
      <button className="secondary" disabled={working || disabled || !newName.trim()} onClick={() => void perform(async () => { await renameProject(project.id, newName); setNewName(''); })}>Переименовать проект</button>
      <label>Добавить запись<select aria-label="Запись для проекта" value={recordingId} onChange={e => setRecordingId(e.target.value)} disabled={working || disabled}><option value="">Выберите запись</option>{recordings.filter(r => !project.recordingIds.includes(r.id)).map(r => <option key={r.id} value={r.id}>{r.title}</option>)}</select></label>
      <button className="secondary" disabled={working || disabled || !recordingId} onClick={() => void perform(async () => { await addRecordingToProject(project.id, recordingId); setRecordingId(''); })}>Добавить в проект</button>
      <button className="secondary" disabled={working || disabled} onClick={() => void exportProjectFolder()}>Экспортировать все записи проекта в новую папку</button>
      <small>Только сохранённые записи; несохранённые правки редактора не входят. Импорт этой копии пока недоступен.</small>
      {exportStatus && <p role="status">{exportStatus}</p>}
      <strong>Записи проекта</strong>
      {project.recordingIds.length === 0 && <small>Записей пока нет.</small>}
      {project.recordingIds.map(id => { const item = recordings.find(r => r.id === id); return <div key={id}><span>{item ? item.title : `Запись недоступна (${id})`}</span>{item && <button className="secondary" disabled={working || disabled} onClick={() => void perform(async () => { const current = (await listRecordings()).find(r => r.id === id); if (!current) throw new Error('Запись больше недоступна'); onOpen(current); })}>Открыть запись</button>}<button className="secondary" disabled={working || disabled} onClick={() => void perform(() => removeRecordingFromProject(project.id, id))}>Убрать из проекта</button></div>; })}
    </>}
  </section>;
}
