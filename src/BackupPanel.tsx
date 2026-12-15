import { useState } from 'react';
import { BACKUP_MAX_BLOB_BYTES, BACKUP_MAX_CHARS, createLocalDatabaseBackup, restoreLocalDatabaseBackupAsCopies } from './database-backup';

export function BackupPanel({ disabled, onRestored }: { disabled: boolean; onRestored: () => Promise<void> }) {
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState('');
  const createBackup = async () => {
    setWorking(true); setStatus('Создаём и проверяем копию…');
    try {
      const archive = await createLocalDatabaseBackup();
      const url = URL.createObjectURL(new Blob([archive], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `local-transcriber-backup-${new Date().toISOString().replaceAll(':', '-')}.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus('Файл передан браузеру. Проверьте его в загрузках. SHA-256 выявляет случайное повреждение, но не подтверждает источник файла.');
    } catch (error) {
      setStatus(`Резервная копия не создана: ${error instanceof Error ? error.message : String(error)}`);
    } finally { setWorking(false); }
  };
  const restoreBackup = async (file?: File) => {
    if (!file) return;
    if (file.size > BACKUP_MAX_CHARS * 3) { setStatus('Файл больше допустимого лимита импорта.'); return; }
    if (!window.confirm('Добавить данные из копии как новые записи? Существующие записи не заменяются. Импорт выполняется одной транзакцией: при ошибке изменения будут отменены.')) return;
    setWorking(true); setStatus('Проверяем архив и добавляем копии…');
    try {
      const result = await restoreLocalDatabaseBackupAsCopies(await file.text());
      await onRestored();
      setStatus(`Импорт завершён: добавлено записей — ${result.recordings}, фрагментов — ${result.chunks}. Исходные записи сохранены.`);
    } catch (error) { setStatus(`Импорт не выполнен; исходные записи не заменялись: ${error instanceof Error ? error.message : String(error)}`); }
    finally { setWorking(false); }
  };
  return <section className="project-tools" aria-label="Резервная копия браузерных данных">
    <strong>Резервная копия браузерных данных</strong>
    <small>Снимок записей и фрагментов. Ограничение — {Math.round(BACKUP_MAX_BLOB_BYTES / (1024 * 1024))} МиБ аудио суммарно; операция использует дополнительную память. Копии не заменяют исходные данные. Метаданные групп проектов и кеши модели не включены.</small>
        <button className="secondary" disabled={disabled || working} onClick={() => void createBackup()}>{working ? 'Создаём копию…' : 'Скачать резервную копию'}</button>
        <label className={`button secondary ${disabled || working ? 'disabled' : ''}`}>Восстановить из копии<input type="file" accept=".json,application/json" disabled={disabled || working} onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; void restoreBackup(file); }}/></label>
    {status && <p role="status">{status}</p>}
  </section>;
}
