import { useEffect, useRef, useState } from 'react';
import { clearRecordingChunks, deleteRecording, finalizeRecording, getRecordingAudio, listRecordings, saveRecording, saveRecordingChunk, type Recording, type Segment } from './storage';
import { transcribe, initializeTranscriber, type TranscriptionProgress } from './transcription';
import { DEFAULT_MODEL, modelName, type ModelChoice } from './model-choice';
import { DraftSaveGuard } from './draft-save-guard';
import { BUILD_NUMBER } from './build-info';

const uid = () => crypto.randomUUID();
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
type ModelState = { phase: 'checking' | 'downloading' | 'initializing' | 'ready' | 'error'; detail?: string; loaded?: number; total?: number };
const progressState = (progress: TranscriptionProgress): ModelState => progress.phase === 'transcribing'
  ? { phase: 'initializing', detail: 'Подготавливаем модель распознавания' }
  : progress;
const modelStateText = (state: ModelState, model: ModelChoice) => {
  if (state.phase === 'ready') return `${modelName(model)} готова. Можно начинать запись.`;
  if (state.phase === 'error') return state.detail || 'Не удалось подготовить модель.';
  if (state.phase === 'checking') return state.detail || 'Проверяем модель на этом устройстве…';
  if (state.phase === 'initializing') return state.detail || 'Запускаем модель на этом устройстве…';
  const loadedMb = Math.max(0, Math.round((state.loaded || 0) / 1048576));
  if (state.total) return `Загрузка ${modelName(model)}: ${Math.min(100, Math.floor(((state.loaded || 0) / state.total) * 100))}% · ${loadedMb} из ${Math.round(state.total / 1048576)} МБ`;
  return `Загрузка ${modelName(model)}: получено ${loadedMb} МБ`;
};

const stamp = (seconds?: number) => seconds == null ? '' : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
function download(data: Blob, filename: string) { const url = URL.createObjectURL(data); const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function MicrophoneMonitor({ input }: { input: MediaStream }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'checking' | 'sound' | 'quiet' | 'unavailable'>('checking');
  const [level, setLevel] = useState(0);
  useEffect(() => {
    let context: AudioContext | undefined; let source: MediaStreamAudioSourceNode | undefined;
    let frame = 0; let cancelled = false; let lastUpdate = 0; let quietSince = performance.now();
    try {
      const AudioContextClass = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) throw new Error('Web Audio unavailable');
      context = new AudioContextClass();
      const analyser = context.createAnalyser(); analyser.fftSize = 2048;
      source = context.createMediaStreamSource(input); source.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const draw = (now: number) => {
        if (cancelled) return;
        if (context?.state !== 'running') { setState('unavailable'); return; }
        analyser.getFloatTimeDomainData(samples);
        let sum = 0; for (const sample of samples) sum += sample * sample;
        const rms = Math.sqrt(sum / samples.length);
        if (rms >= 0.01) quietSince = now;
        if (now - lastUpdate > 150) { setLevel(Math.min(100, Math.round(rms * 500))); setState(now - quietSince > 3000 ? 'quiet' : rms >= 0.01 ? 'sound' : 'checking'); lastUpdate = now; }
        const element = canvas.current; const ctx = element?.getContext('2d');
        if (element && ctx) {
          const width = element.width, height = element.height;
          ctx.clearRect(0, 0, width, height); ctx.strokeStyle = '#8b7cf6'; ctx.lineWidth = 2; ctx.beginPath();
          for (let x = 0; x < width; x++) { const sample = samples[Math.floor(x * samples.length / width)]; const y = height / 2 - sample * height * 0.45; if (!x) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
          ctx.stroke();
        }
        frame = requestAnimationFrame(draw);
      };
      void context.resume().then(() => { if (!cancelled) frame = requestAnimationFrame(draw); }).catch(() => { if (!cancelled) setState('unavailable'); });
    } catch { setState('unavailable'); }
    return () => { cancelled = true; cancelAnimationFrame(frame); source?.disconnect(); if (context && context.state !== 'closed') void context.close().catch(() => {}); };
  }, [input]);
  return <section className="mic-monitor" aria-label="Уровень микрофона"><div className="mic-monitor-head"><strong><span className="mic-dot"/> Микрофон</strong><span>{state === 'unavailable' ? 'Индикатор недоступен' : state === 'quiet' ? 'Тихий сигнал — проверьте микрофон' : state === 'sound' ? 'Звук поступает' : 'Проверяем сигнал…'}</span></div>{state !== 'unavailable' && <><canvas ref={canvas} width={600} height={64} aria-hidden="true"/><div className="mic-level" role="meter" aria-label="Уровень сигнала микрофона" aria-valuemin={0} aria-valuemax={100} aria-valuenow={level}><span style={{ width: `${level}%` }}/></div></>}</section>;
}
export default function App() {
  const [model, setModel] = useState<ModelChoice>(DEFAULT_MODEL);
  const [modelState, setModelState] = useState<ModelState>({ phase: 'checking' });
  const [items, setItems] = useState<Recording[]>([]); const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Recording | null>(null); const [dirty, setDirty] = useState(false);
  const [error, setError] = useState(''); const [status, setStatus] = useState(''); const [recording, setRecording] = useState(false); const [busy, setBusy] = useState(false); const [audioUrl, setAudioUrl] = useState('');
  const [liveText, setLiveText] = useState<Segment[]>([]); const [finishing, setFinishing] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null); const stream = useRef<MediaStream | null>(null); const controller = useRef<AbortController | null>(null); const starting = useRef(false); const modelAttempt = useRef(0);
  const draftSaveGuard = useRef(new DraftSaveGuard()).current;
  const markDraftDirty = () => { draftSaveGuard.markEdited(); setDirty(true); };
  const refresh = async () => setItems((await listRecordings()).sort((a,b) => b.createdAt - a.createdAt));
  const loadModel = async (selectedModel: ModelChoice) => {
    const attempt = ++modelAttempt.current;
    setModelState({ phase: 'checking', detail: `Проверяем ${modelName(selectedModel)} на этом устройстве…` });
    try {
      await initializeTranscriber(selectedModel, progress => {
        if (attempt === modelAttempt.current) setModelState(progressState(progress));
      });
      if (attempt === modelAttempt.current) setModelState({ phase: 'ready' });
    } catch (e) {
      if (attempt === modelAttempt.current) setModelState({ phase: 'error', detail: `Не удалось подготовить модель: ${message(e)}` });
    }
  };
  useEffect(() => { refresh().catch(e => setError(message(e))); return () => { stream.current?.getTracks().forEach(t => t.stop()); controller.current?.abort(); }; }, []);
  useEffect(() => { void loadModel(model); return () => { modelAttempt.current += 1; }; }, [model]);
  useEffect(() => { if (!draft?.audio) { setAudioUrl(''); return; } const url = URL.createObjectURL(draft.audio); setAudioUrl(url); return () => URL.revokeObjectURL(url); }, [draft?.audio]);
  const canLeave = () => !dirty || window.confirm('Есть несохранённые изменения. Отменить их?');
  const select = (item: Recording) => { if (!canLeave()) return; setSelected(item.id); setDraft(item); setDirty(false); setError(''); if (item.incomplete) setStatus('Это незавершённая запись. Доступно только сохранённое аудио; проверьте воспроизведение и при необходимости запустите распознавание повторно.'); };
  const add = async (audio: Blob, title: string) => { if (!audio.size) throw new Error('Аудиофайл пуст.'); const item: Recording = { id: uid(), title, createdAt: Date.now(), audio, segments: [] }; await saveRecording(item); await refresh(); setSelected(item.id); setDraft(item); setDirty(false); setStatus('Запись сохранена на этом устройстве'); };
  const start = async () => {
    if (modelState.phase !== 'ready') { setStatus(modelStateText(modelState, model)); return; }
    if (starting.current || !canLeave()) return;
    starting.current = true;
    setError(''); setLiveText([]);
    let s: MediaStream | null = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('Запись микрофона недоступна в этом браузере или контексте.');
      s = await navigator.mediaDevices.getUserMedia({ audio: true });
      const input = s; stream.current = input;
      // A separate continuous recorder preserves the complete original independently of inference.
      const full = new MediaRecorder(input); recorder.current = full;
      const id = uid(); const createdAt = Date.now();
      const title = `Запись ${new Date(createdAt).toLocaleString('ru-RU')}`;
      let segments: Segment[] = []; let item: Recording | null = null; let saveFailed = false; let audioChunkCount = 0;
      let queue = Promise.resolve(); let writes = Promise.resolve(); let part: MediaRecorder | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined; let stopping = false;
      const persist = () => {
        if (!item) return;
        const snapshot = { ...item, segments: [...segments] }; item = snapshot;
        writes = writes.then(async () => { await saveRecording(snapshot); }).catch(e => { saveFailed = true; setDirty(true); setError(`Не удалось сохранить запись: ${message(e)}. Экспортируйте аудио и повторите сохранение.`); });
      };
      const nextPart = () => {
        if (stopping) return;
        const started = (Date.now() - createdAt) / 1000;
        const current = new MediaRecorder(input); part = current; const pieces: Blob[] = [];
        current.ondataavailable = e => { if (e.data.size) pieces.push(e.data); };
        current.onerror = () => setError('Ошибка записи фрагмента для распознавания; основная запись продолжается.');
        current.onstop = () => {
          const blob = new Blob(pieces, { type: current.mimeType || 'audio/webm' });
          if (blob.size) {
            queue = queue.then(async () => {
              try {
                const result = await transcribe(blob, { model, diarize: false, onProgress: p => setStatus(p.phase === 'transcribing' ? `Распознавание фрагмента: ${Math.round(p.progress * 100)}%` : modelStateText(progressState(p), model)) });
                const found: Segment[] = result.segments.map(x => ({ id: uid(), text: x.text, start: x.start + started, end: x.end + started, speaker: x.speaker ?? 'Неизвестный спикер' }));
                if (!found.length && result.text) found.push({ id: uid(), text: result.text, start: started, speaker: 'Неизвестный спикер' });
                segments = [...segments, ...found]; setLiveText([...segments]);
                if (item) { item = { ...item, segments: [...segments] }; setDraft(item); persist(); }
              } catch (e) { setError(`Не удалось распознать фрагмент: ${message(e)}. Проверьте, сохранена ли аудиозапись. Если сохранена, можно выбрать Whisper и повторить распознавание.`); }
            });
          }
          if (!stopping) nextPart();
        };
        current.start(); timer = setTimeout(() => { if (current.state !== 'inactive') current.stop(); }, 15000);
      };
      full.ondataavailable = e => {
        if (!e.data.size) return;
        const sequence = audioChunkCount++;
        item = { id, title, createdAt, audio: new Blob(), segments: [...segments], incomplete: true };
        const checkpoint = { ...item };
        writes = writes.then(async () => {
          try { await saveRecordingChunk(checkpoint, sequence, e.data); }
          catch { await saveRecordingChunk(checkpoint, sequence, e.data); }
          if (sequence === 0) await refresh();
        }).catch(error => {
          saveFailed = true;
          setError(`Контрольную точку записи не удалось сохранить: ${message(error)}. Не закрывайте страницу; итоговый файл может оказаться неполным.`);
        });
      };
      full.onerror = () => setError('Ошибка записи микрофона. Будут сохранены доступные данные.');
      full.onstop = () => {
        stopping = true; if (timer) clearTimeout(timer);
        setRecording(false); setFinishing(true);
        const partStopped = new Promise<void>(resolve => {
          if (!part || part.state === 'inactive') { resolve(); return; }
          part.addEventListener('stop', () => resolve(), { once: true }); part.stop();
        });
        input.getTracks().forEach(t => t.stop()); stream.current = null;
        void partStopped.then(() => queue).then(async () => {
          await writes;
          const audio = await getRecordingAudio(id);
          if (!audio.size) { setError('Запись завершена, но аудиоданные не сохранились.'); return; }
          item = { id, title, createdAt, audio, segments: [...segments], incomplete: true };
          setSelected(id); setDraft(item); setDirty(false);
          if (!saveFailed) {
            const finalized = { ...item, incomplete: false };
            await finalizeRecording(finalized);
            item = finalized; setDraft(finalized);
          }
          await refresh();
        }).catch(error => {
          saveFailed = true;
          setError(`Не удалось завершить сохранение: ${message(error)}. Сохранённые фрагменты могут остаться в списке как незавершённая запись.`);
        }).finally(() => {
          setFinishing(false);
          setStatus(!item ? 'Запись завершена, аудио не получено.' : saveFailed ? 'Запись завершена не полностью. Откройте незавершённую запись и экспортируйте доступное аудио.' : 'Запись сохранена на устройстве. Проверьте распознанный текст.');
        });
      };
      full.start(1000); setRecording(true);
      try { nextPart(); } catch (e) { setError(`Не удалось запустить распознавание: ${message(e)}. Основная запись продолжается.`); }
      setStatus('Идёт запись. Первый фрагмент будет передан на распознавание примерно через 15 секунд; аудио сохраняется на этом устройстве.');
    } catch (e) { s?.getTracks().forEach(t => t.stop()); setError(message(e)); } finally { starting.current = false; }
  };
  const save = async () => { if (!draft) return; setError(''); try { const saved = await draftSaveGuard.save(draft, async snapshot => { await saveRecording(snapshot); if (!snapshot.audio.size) await clearRecordingChunks(snapshot.id); await refresh(); }); if (saved) { setDirty(false); setStatus('Изменения сохранены'); } else { setDirty(true); setStatus('Во время сохранения появились новые изменения. Нажмите «Сохранить» ещё раз.'); } } catch(e) { setError(`Не удалось сохранить: ${message(e)}`); } };
  const remove = async () => { if (!draft || !window.confirm(`Удалить «${draft.title}» вместе с аудио и текстом? Это действие нельзя отменить.`)) return; try { await deleteRecording(draft.id); setDraft(null); setSelected(null); setDirty(false); await refresh(); setStatus('Запись удалена'); } catch(e) { setError(message(e)); } };
  const run = async () => { if (!draft || busy || !draft.audio.size || modelState.phase !== 'ready') return; if (draft.segments.length && !window.confirm('Заменить текущий текст результатом распознавания?')) return; setError(''); setBusy(true); const abort = new AbortController(); controller.current = abort; try { const result = await transcribe(draft.audio, { model, signal: abort.signal, onProgress: p => setStatus(p.phase === 'transcribing' ? `Распознавание: ${Math.round(p.progress * 100)}%` : modelStateText(progressState(p), model)) }); const segments: Segment[] = result.segments.map(s => ({ id: uid(), text: s.text, start: s.start, end: s.end, speaker: s.speaker ?? 'Неизвестный спикер' })); if (!segments.length && result.text) segments.push({ id: uid(), text: result.text, speaker: 'Неизвестный спикер' }); setDraft({ ...draft, segments }); markDraftDirty(); setStatus(result.diarization === 'unavailable' ? 'Распознавание завершено. Автоматическое разделение спикеров недоступно; имена можно указать вручную. Сохраните изменения.' : 'Распознавание завершено. Сохраните изменения.'); } catch(e) { setError(abort.signal.aborted ? 'Распознавание отменено.' : `Ошибка распознавания: ${message(e)}. Можно выбрать Whisper и повторить; текущий текст не изменён.`); } finally { controller.current = null; setBusy(false); } };
  const updateSegment = (id: string, patch: Partial<Segment>) => { if (!draft) return; setDraft({ ...draft, segments: draft.segments.map(s => s.id === id ? { ...s, ...patch } : s) }); markDraftDirty(); };
  return <div className="layout"><aside className="sidebar"><div className="brand"><span className="brandicon">◉</span><div><strong>Локально</strong><small>Расшифровка аудио</small></div></div><div className="sidehead"><span>МОИ ЗАПИСИ</span><span>{items.length}</span></div><nav aria-label="Записи">{items.length === 0 && <p className="empty-side">Здесь появятся ваши записи</p>}{items.map(item => <button key={item.id} className={`item ${selected === item.id ? 'active' : ''}`} disabled={busy || recording || finishing} onClick={() => select(item)}><span className="itemicon">♫</span><span><b>{item.title}{item.incomplete ? ' · запись прервана' : ''}</b><small>{new Date(item.createdAt).toLocaleString('ru-RU')}</small></span></button>)}</nav><div className="privacy">🔒 Данные хранятся в браузере на этом устройстве</div></aside><main><header><div><p className="eyebrow">ВАШЕ РАБОЧЕЕ ПРОСТРАНСТВО</p><h1>Расшифровка аудио</h1><p className="muted">Записывайте, редактируйте и сохраняйте текст локально.</p></div><span className="localbadge">● На устройстве · Сборка {BUILD_NUMBER}</span></header><section className={`model-status ${modelState.phase}`} data-model-state={modelState.phase} role="status" aria-live="polite"><div className="model-status-mark" aria-hidden="true">{modelState.phase === 'ready' ? '✓' : modelState.phase === 'error' ? '!' : '◌'}</div><div className="model-status-copy"><p className="eyebrow">ПОДГОТОВКА РАСПОЗНАВАНИЯ</p><strong>{modelStateText(modelState, model)}</strong><small>Модель загружается и запускается на этом устройстве. Первый файл модели GigaAM — около 225 МБ для загрузки; это не оценка потребления оперативной памяти. Кэш браузера может быть очищен.</small></div>{modelState.phase === 'downloading' && modelState.total ? <progress aria-label="Загрузка модели" max={modelState.total} value={modelState.loaded || 0}/> : modelState.phase !== 'ready' && modelState.phase !== 'error' ? <span className="model-spinner" aria-hidden="true"/> : null}{modelState.phase === 'error' && <button className="secondary" onClick={() => void loadModel(model)}>Повторить</button>}</section><section className="capture"><div><label>Модель распознавания <select aria-label="Модель распознавания" value={model} disabled={busy || recording || finishing} onChange={e => setModel(e.target.value as ModelChoice)}><option value="gigaam-v3-ctc">GigaAM v3 CTC (по умолчанию)</option><option value="Xenova/whisper-small">Whisper small (запасной вариант)</option></select></label><p className="muted">{model === DEFAULT_MODEL ? "GigaAM: без автоматической пунктуации и разделения спикеров. При ошибке выберите Whisper вручную; автоматического переключения нет." : "Whisper: разделение спикеров может быть недоступно. При записи по фрагментам имена спикеров могут не совпадать."} Модель загружается из сети; аудио обрабатывается в браузере.</p><h2>Новая запись</h2><p className="muted">Запишите голос или выберите аудиофайл</p></div><div className="actions"><button className={recording ? 'danger primary' : 'primary'} disabled={busy || finishing || (!recording && modelState.phase !== 'ready')} onClick={() => recording ? recorder.current?.stop() : void start()}>{recording ? '■  Остановить' : '●  Записать'}</button><label className={`button secondary ${recording || busy || finishing ? 'disabled' : ''}`}>↑  Загрузить файл<input type="file" accept="audio/*,video/*" disabled={recording || busy || finishing} onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (!file || !canLeave()) return; setError(''); void add(file, file.name).catch(err => setError(message(err))); }}/></label></div></section>{recording && stream.current && <MicrophoneMonitor input={stream.current}/>} {status && <div role="status" className="notice">{status}</div>}{error && <div role="alert" className="error">{error}</div>}{(recording || finishing) && <section className="editor"><h2>Распознавание во время записи</h2><p className="muted">Фрагменты обрабатываются последовательно; скорость зависит от устройства. Аудио записывается независимо.</p>{liveText.length ? liveText.map(segment => <p key={segment.id}>{stamp(segment.start)} {segment.text}</p>) : <p>Ожидание результата распознавания…</p>}</section>}{!draft ? <section className="blank"><div className="blankicon">♫</div><h2>Всё начинается с записи</h2><p>Создайте запись или загрузите файл, чтобы приступить к работе.</p></section> : <section className="editor"><div className="editorhead"><div><p className="eyebrow">ЗАПИСЬ</p><label className="sr-only" htmlFor="title">Название записи</label><input id="title" className="title" value={draft.title} disabled={busy} onChange={e => { setDraft({ ...draft, title: e.target.value }); markDraftDirty(); }}/><p className="muted">{new Date(draft.createdAt).toLocaleString('ru-RU')} · {dirty ? 'Есть несохранённые изменения' : 'Сохранено на устройстве'}</p></div><button className="textdanger" disabled={busy || recording || finishing} onClick={() => void remove()}>Удалить запись</button></div>{draft.audio.size ? <audio controls src={audioUrl || undefined} preload="metadata">Ваш браузер не поддерживает воспроизведение аудио.</audio> : <p className="muted">Аудио удалено</p>}
<div className="actions"><button className="textdanger" disabled={busy || recording || finishing || !draft.audio.size} onClick={() => { if (window.confirm('Удалить аудио? Текст останется. Сохраните изменения.')) { setDraft({ ...draft, audio: new Blob() }); markDraftDirty(); } }}>Удалить аудио</button><button className="textdanger" disabled={busy || recording || finishing || !draft.segments.length} onClick={() => { if (window.confirm('Удалить весь текст? Аудио останется. Сохраните изменения.')) { setDraft({ ...draft, segments: [] }); markDraftDirty(); } }}>Удалить текст</button></div><div className="transcripthead"><div><h2>Транскрипция</h2><p className="muted">Текст и имена спикеров можно редактировать вручную</p></div><div className="actions">{busy ? <button className="secondary" onClick={() => controller.current?.abort()}>Отменить</button> : <button className="secondary" disabled={recording || finishing || !draft.audio.size || modelState.phase !== 'ready'} onClick={() => void run()}>✦ Распознать</button>}</div></div>{draft.segments.length === 0 ? <div className="textempty">Текста пока нет. Запустите распознавание или добавьте фрагмент вручную.</div> : draft.segments.map((seg, i) => <div className="segment" key={seg.id}><div className="segmentmeta"><label>Спикер <input aria-label={`Спикер фрагмента ${i+1}`} disabled={busy || recording || finishing} value={seg.speaker} onChange={e => updateSegment(seg.id, { speaker: e.target.value })}/></label><span>{stamp(seg.start)}{seg.end != null ? ` — ${stamp(seg.end)}` : ''}</span><button className="delete-segment" disabled={busy || recording || finishing} onClick={() => { setDraft({ ...draft, segments: draft.segments.filter(s => s.id !== seg.id) }); markDraftDirty(); }} aria-label={`Удалить фрагмент ${i+1}`}>×</button></div><textarea aria-label={`Текст фрагмента ${i+1}`} disabled={busy || recording || finishing} value={seg.text} onChange={e => updateSegment(seg.id, { text: e.target.value })}/></div>)}<div className="footeractions"><button className="secondary" disabled={busy || recording || finishing} onClick={() => { setDraft({ ...draft, segments: [...draft.segments, { id: uid(), speaker: 'Спикер 1', text: '' }] }); markDraftDirty(); }}>＋ Добавить фрагмент</button><div className="actions"><button className="secondary" onClick={() => download(new Blob([draft.segments.map(s => `${s.speaker}${s.start != null ? ` [${stamp(s.start)}]` : ''}: ${s.text}`).join('\n\n')], { type: 'text/plain;charset=utf-8' }), `${draft.title || 'transcript'}.txt`)}>↓ Экспорт текста</button><button className="secondary" disabled={!draft.audio.size} onClick={() => download(draft.audio, draft.title || 'audio')}>↓ Аудио</button><button className="primary" disabled={!dirty || busy || recording || finishing} onClick={() => void save()}>Сохранить</button></div></div></section>}<p className="footnote">Удаление данных браузера может удалить записи. Экспортируйте важные файлы.</p></main></div>;
}
