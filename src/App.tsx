import { useEffect, useRef, useState } from 'react';
import { deleteRecordingAudio, deleteRecording, finalizeRecording, getRecordingAudio, listRecordings, saveRecording, saveRecordingChunk, type Recording, type Segment } from './storage';
import { transcribe, transcribePcm, initializeTranscriber, type TranscriptionProgress } from './transcription';
import { startLiveCapture } from './live-capture';
import type { LiveAudioSegment } from './live-audio';
import { DEFAULT_MODEL, modelName, type ModelChoice } from './model-choice';
import { DraftSaveGuard } from './draft-save-guard';
import { ProcessProgress } from './ProcessProgress';
import { formatElapsed, progressViewForModel, type ProcessProgressView } from './process-progress';
import { BUILD_NUMBER } from './build-info';
import { formatTranscriptText, renameSpeaker, numberSpeakers, splitSegmentAt } from './speaker-tools';
import { EmergencyAudioBuffer, loadCommittedAudioChunks } from './emergency-audio';
import { exportProject, importProject, MAX_ARCHIVE_CHARS } from './project-archive';
import { listDirectoryProjects, saveProjectInDirectory, type ProjectDirectory } from './project-folder';
import { ProjectPanel } from './ProjectPanel';
import { BackupPanel } from './BackupPanel';
import { recordingAudioStatus } from './recording-audio-status';
import { emptyLiveProgress, liveProgressDetail, liveProgressTitle, type LiveSessionProgress } from './live-progress';
import { LiveRecognitionStatus } from './LiveRecognitionStatus';

// Bound live inference memory; the independent recorder retains the complete original.
export function createLiveSession(
  start: (emit: (audio: LiveAudioSegment) => void) => Promise<() => Promise<void>>,
  process: (audio: LiveAudioSegment) => Promise<void | boolean | 'cancelled'>,
  onOverflow: () => void,
  onError: (error: unknown) => void = () => {},
  onProgress: (state: LiveSessionProgress) => void = () => {},
) {
  let queue = Promise.resolve(); let pending = 0; let waiting = 0; let closed = false; let warned = false;
  let current: LiveAudioSegment | null = null; let sampleRate: number | undefined; let processedThroughSample = 0;
  let failedSegments = 0; let droppedSegments = 0;
  const publish = () => onProgress({
    current: current ? { startSeconds: current.startSample / current.sampleRate, endSeconds: current.endSample / current.sampleRate } : null,
    queuedSegments: waiting,
    pendingSegments: pending,
    processedThroughSeconds: sampleRate ? processedThroughSample / sampleRate : 0,
    failedSegments,
    droppedSegments,
  });
  const emit = (audio: LiveAudioSegment) => {
    if (closed) return;
    if (pending >= 8) {
      droppedSegments++;
      if (!warned) { warned = true; onOverflow(); }
      publish();
      return;
    }
    pending++; waiting++; publish();
    queue = queue.then(async () => {
      waiting--; current = audio; publish();
      let succeeded = false; let cancelled = false;
      try {
        const outcome = await process(audio);
        cancelled = outcome === 'cancelled';
        succeeded = !cancelled && outcome !== false;
      } catch (error) { onError(error); }
      finally {
        if (succeeded) {
          sampleRate ??= audio.sampleRate;
          // Keep the displayed frontier contiguous; a later successful batch cannot hide a failed gap.
          if (audio.sampleRate === sampleRate && audio.startSample <= processedThroughSample) {
            processedThroughSample = Math.max(processedThroughSample, audio.endSample);
          }
        } else if (!cancelled) failedSegments++;
        current = null; pending--; publish();
      }
    });
  };
  const startup = Promise.resolve().then(() => start(emit)).catch(error => { onError(error); return null; });
  let stopping: Promise<void> | undefined;
  return { stop: () => stopping ??= (async () => {
    try { const stop = await startup; if (stop) await stop(); }
    catch (error) { onError(error); }
    finally { closed = true; }
    await queue;
  })() };
}

export async function waitForLiveStop(stop: Promise<void>, timeoutMs?: number, signal?: AbortSignal): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const choices: Promise<boolean>[] = [stop.then(() => true)];
    if (timeoutMs !== undefined) choices.push(new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }));
    if (signal) choices.push(new Promise<false>(resolve => {
      onAbort = () => resolve(false);
      if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
    }));
    return await Promise.race(choices);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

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
  return <section className="mic-monitor" aria-label="Уровень микрофона"><div className="mic-monitor-head"><strong><span className="mic-visual" aria-hidden="true" data-state={state} data-level={level}><span className="mic-ring" style={{ opacity: state === 'sound' ? Math.min(1, 0.34 + level / 150) : state === 'unavailable' ? 0.08 : 0.14, transform: `scale(${1 + Math.min(level, 100) / 600})` }}/><span className="mic-core"><svg viewBox="0 0 24 24" focusable="false"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5 11.5a7 7 0 0 0 14 0M12 18.5V22M9 22h6"/></svg></span></span><span>Микрофон</span></strong><span>{state === 'unavailable' ? 'Индикатор недоступен' : state === 'quiet' ? 'Тихий сигнал — проверьте микрофон' : state === 'sound' ? 'Звук поступает' : 'Проверяем сигнал…'}</span></div>{state !== 'unavailable' && <><canvas ref={canvas} width={600} height={64} aria-hidden="true"/><div className="mic-level" role="meter" aria-label="Уровень сигнала микрофона" aria-valuemin={0} aria-valuemax={100} aria-valuenow={level}><span style={{ width: `${level}%` }}/></div></>}</section>;
}
export default function App() {
  const [model, setModel] = useState<ModelChoice>(DEFAULT_MODEL);
  const [autoSpeakers, setAutoSpeakers] = useState(false);
  const [modelState, setModelState] = useState<ModelState>({ phase: 'checking' });
  const [processState, setProcessState] = useState<ProcessProgressView>({ phase: 'checking', title: `Проверяем ${modelName(DEFAULT_MODEL)}`, detail: 'Подготавливаем распознавание на этом устройстве…' });
  const [items, setItems] = useState<Recording[]>([]); const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Recording | null>(null); const [dirty, setDirty] = useState(false);
  const [error, setError] = useState(''); const [recording, setRecording] = useState(false); const [busy, setBusy] = useState(false); const [audioUrl, setAudioUrl] = useState('');
  const [liveText, setLiveText] = useState<Segment[]>([]); const [liveProgress, setLiveProgress] = useState<LiveSessionProgress>(emptyLiveProgress); const [finishing, setFinishing] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const recordingElapsed = useRef(0);
  const [requestingMicrophone, setRequestingMicrophone] = useState(false);
  const [toolDrawer, setToolDrawer] = useState<'settings' | 'saves' | null>(null);
  const toolDialogRef = useRef<HTMLDialogElement>(null);
  const toolTriggerRef = useRef<HTMLButtonElement | null>(null);
  const openToolDrawer = (drawer: 'settings' | 'saves', trigger: HTMLButtonElement) => {
    toolTriggerRef.current = trigger; setToolDrawer(drawer);
    if (toolDialogRef.current && !toolDialogRef.current.open) toolDialogRef.current.showModal();
  };
  const closeToolDrawer = () => {
    const dialog = toolDialogRef.current;
    const trigger = toolTriggerRef.current;
    if (dialog?.open) dialog.close();
    setToolDrawer(null);
    if (trigger?.isConnected) trigger.focus();
  };
  // Deep links from the separate Android launcher widget: never start the microphone automatically.
  const widgetRecordingsRef = useRef(false);
  useEffect(() => {
    const handleWidgetLink = () => {
      const hash = window.location.hash;
      if (hash !== '#recordings' && hash !== '#record') return;
      if (hash === '#recordings') {
        const trigger = document.getElementById('saves-launcher');
        if (trigger instanceof HTMLButtonElement) {
          widgetRecordingsRef.current = true;
          openToolDrawer('saves', trigger);
          const details = document.querySelector<HTMLDetailsElement>('details.recordings-disclosure');
          if (details) { details.open = true; widgetRecordingsRef.current = false; }
        }
      } else {
        if (toolDialogRef.current?.open) toolDialogRef.current.close();
        setToolDrawer(null);
        document.querySelector('.capture')?.scrollIntoView({ block: 'start' });
      }
      // Allow the same widget shortcut to be used again while this tab is open.
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    };
    handleWidgetLink();
    window.addEventListener('hashchange', handleWidgetLink);
    return () => window.removeEventListener('hashchange', handleWidgetLink);
  }, []);
  useEffect(() => {
    if (toolDrawer === 'saves' && widgetRecordingsRef.current) {
      const details = document.querySelector<HTMLDetailsElement>('details.recordings-disclosure');
      if (details) { details.open = true; widgetRecordingsRef.current = false; }
    }
  }, [toolDrawer]);
  const [projectDirectory, setProjectDirectory] = useState<ProjectDirectory | null>(null);
  const [directoryFiles, setDirectoryFiles] = useState<Awaited<ReturnType<typeof listDirectoryProjects>>>([]);
  const [folderFile, setFolderFile] = useState('');
  const [emergency, setEmergency] = useState<{ buffer: EmergencyAudioBuffer; title: string; ready: boolean } | null>(null);
  const emergencyRef = useRef(false);
  const finishWithoutText = useRef<AbortController | null>(null);
  const recordingGuard = useRef(false);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (emergencyRef.current || recordingGuard.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  const recorder = useRef<MediaRecorder | null>(null); const stream = useRef<MediaStream | null>(null); const controller = useRef<AbortController | null>(null); const starting = useRef(false); const modelAttempt = useRef(0); const recordingStartedAt = useRef<number | null>(null);
  const draftSaveGuard = useRef(new DraftSaveGuard()).current;
  const markDraftDirty = () => { draftSaveGuard.markEdited(); setDirty(true); };
  const setStatus = (text: string) => {
    if (!text) return;
    const recognition = text.match(/Распознавание(?: фрагмента)?:\s*(\d+)%/i);
    if (recognition) {
      setProcessState({ phase: 'transcribing', title: recognition[0].startsWith('Распознавание фрагмента') ? 'Распознаём фрагмент аудио' : 'Распознаём аудио', ratio: Number(recognition[1]) / 100 });
      return;
    }
    if (text.startsWith('Идёт запись.')) {
      const elapsedSeconds = recordingStartedAt.current === null ? 0 : (Date.now() - recordingStartedAt.current) / 1000;
      setProcessState({ phase: 'recording', title: 'Записываем аудио', detail: 'Аудио сохраняется локально; распознавание выполняется по фрагментам.', elapsedSeconds });
      return;
    }
    if (/новые изменения|незавершённая запись/i.test(text)) {
      setProcessState({ phase: 'attention', title: 'Требуется внимание', detail: text });
      return;
    }
    if (/не получено|не полностью|не удалось|ошибка/i.test(text)) {
      setProcessState({ phase: 'error', title: 'Операция завершилась не полностью', detail: text });
      return;
    }
    if (modelState.phase !== 'ready' && /модель|проверяем|загрузка|запускаем/i.test(text)) return;
    setProcessState({ phase: 'done', title: text });
  };
  const refresh = async () => setItems((await listRecordings()).sort((a,b) => b.createdAt - a.createdAt));
  const loadModel = async (selectedModel: ModelChoice) => {
    const attempt = ++modelAttempt.current;
    setModelState({ phase: 'checking', detail: `Проверяем ${modelName(selectedModel)} на этом устройстве…` });
    setProcessState({ phase: 'checking', title: `Проверяем ${modelName(selectedModel)}`, detail: 'Проверяем, доступна ли модель в локальном кэше…' });
    try {
      await initializeTranscriber(selectedModel, progress => {
        if (attempt === modelAttempt.current) {
          setModelState(progressState(progress));
          setProcessState(current => ['checking', 'downloading', 'initializing'].includes(current.phase) ? progressViewForModel(progress, modelName(selectedModel)) : current);
        }
      });
      if (attempt === modelAttempt.current) {
        setModelState({ phase: 'ready' });
        setProcessState(current => ['checking', 'downloading', 'initializing'].includes(current.phase) ? { phase: 'ready', title: `${modelName(selectedModel)} готова`, detail: 'Можно записать голос или загрузить аудиофайл.' } : current);
      }
    } catch (e) {
      if (attempt === modelAttempt.current) {
        const detail = `Не удалось подготовить модель: ${message(e)}`;
        setModelState({ phase: 'error', detail });
        setProcessState(current => ['checking', 'downloading', 'initializing'].includes(current.phase) ? { phase: 'error', title: 'Модель не готова', detail } : current);
      }
    }
  };
  useEffect(() => { refresh().catch(e => setError(message(e))); return () => { stream.current?.getTracks().forEach(t => t.stop()); controller.current?.abort(); }; }, []);
  useEffect(() => { void loadModel(model); return () => { modelAttempt.current += 1; }; }, [model]);
  useEffect(() => { if (!draft?.audio) { setAudioUrl(''); return; } const url = URL.createObjectURL(draft.audio); setAudioUrl(url); return () => URL.revokeObjectURL(url); }, [draft?.audio]);
  useEffect(() => {
    if (!recording) return;
    const update = () => {
      if (recordingStartedAt.current === null) return;
      const elapsedSeconds = (Date.now() - recordingStartedAt.current) / 1000;
      recordingElapsed.current = elapsedSeconds;
      setRecordingSeconds(elapsedSeconds);
      setProcessState(current => current.phase === 'recording' ? { ...current, elapsedSeconds } : current);
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [recording]);
  const canLeave = () => !dirty || window.confirm('Есть несохранённые изменения. Отменить их?');
  const select = (item: Recording) => { if (!canLeave()) return; setSelected(item.id); setDraft(item); setDirty(false); setError(''); if (item.incomplete) setStatus('Это незавершённая запись. Доступно только сохранённое аудио; проверьте воспроизведение и при необходимости запустите распознавание повторно.'); };
  const add = async (audio: Blob, title: string) => { if (!audio.size) throw new Error('Аудиофайл пуст.'); const item: Recording = { id: uid(), title, createdAt: Date.now(), audio, segments: [] }; await saveRecording(item); await refresh(); setSelected(item.id); setDraft(item); setDirty(false); setStatus('Запись сохранена на этом устройстве'); };
  const start = async () => {
    if (modelState.phase !== 'ready') { setStatus(modelStateText(modelState, model)); return; }
    if (emergencyRef.current) { setError('Сначала скачайте аварийное аудио; новая запись заблокирована.'); return; }
    if (starting.current || !canLeave()) return;
    starting.current = true; setRequestingMicrophone(true);
    setError(''); setLiveText([]); setLiveProgress(emptyLiveProgress()); recordingElapsed.current = 0; setRecordingSeconds(0);
    let s: MediaStream | null = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('Запись микрофона недоступна в этом браузере или контексте.');
      s = await navigator.mediaDevices.getUserMedia({ audio: true });
      const input = s; stream.current = input;
      // A separate continuous recorder preserves the complete original independently of inference.
      const full = new MediaRecorder(input); recorder.current = full;
      const id = uid(); const createdAt = Date.now();
      const title = `Запись ${new Date(createdAt).toLocaleString('ru-RU')}`;
      let segments: Segment[] = []; let item: Recording | null = null; let saveFailed = false; let recorderFailed = false; let acceptLive = true;
      let writes = Promise.resolve();
      const buffer = new EmergencyAudioBuffer({ maxBytes: 16 * 1024 * 1024, loadPrefix: () => loadCommittedAudioChunks(id), save: async (sequence, blob) => {
        const checkpoint: Recording = { id, title, createdAt, audio: new Blob(), segments: [...segments], incomplete: true };
        try { await saveRecordingChunk(checkpoint, sequence, blob); }
        catch { await saveRecordingChunk(checkpoint, sequence, blob); }
      } });
      const failStorage = (reason: string) => {
        saveFailed = true; emergencyRef.current = true; setDirty(true);
        finishWithoutText.current?.abort();
        setEmergency({ buffer, title, ready: false });
        setError(`Ошибка хранения: ${reason}. Запись остановлена. Аварийное аудио находится в памяти; не закрывайте страницу.`);
        if (full.state !== 'inactive') full.stop();
      };
      let liveSession: ReturnType<typeof createLiveSession> | null = null;
      const persist = () => {
        if (!item) return;
        const snapshot = { ...item, segments: [...segments] }; item = snapshot;
        writes = writes.then(async () => { if (!saveFailed) await saveRecording(snapshot); }).catch(e => { setDirty(true); failStorage(message(e)); });
      };
      const processAudio = async (audio: LiveAudioSegment): Promise<boolean | 'cancelled'> => {
        if (!acceptLive) return 'cancelled';
        const started = audio.startSample / audio.sampleRate;
        try {
          const result = await transcribePcm(audio.samples, audio.sampleRate, { model, diarize: false, onProgress: () => {} });
          if (!acceptLive) return 'cancelled';
          const found: Segment[] = result.segments.map(x => ({ id: uid(), text: x.text, start: x.start + started, end: x.end + started, speaker: x.speaker ?? 'Неизвестный спикер' }));
          if (!found.length && result.text) found.push({ id: uid(), text: result.text, start: started, speaker: 'Неизвестный спикер' });
          segments = [...segments, ...found]; setLiveText([...segments]);
          if (item) { item = { ...item, segments: [...segments] }; setDraft(item); persist(); }
          return true;
        } catch (e) {
          if (acceptLive) setError(`Не удалось распознать фрагмент: ${message(e)}. Проверьте, сохранена ли аудиозапись. Если сохранена, можно выбрать Whisper и повторить распознавание.`);
          return false;
        }
      };
      full.ondataavailable = e => {
        if (!e.data.size) return;
        const blob = e.data;
        item = { id, title, createdAt, audio: new Blob(), segments: [...segments], incomplete: true };
        writes = writes.then(async () => {
          await buffer.appendOrRetainOverflow(blob);
          if (buffer.status.kind !== 'healthy' && !saveFailed) failStorage(buffer.status.error?.message || 'аварийный буфер заполнен');
        });
      };
      full.onerror = () => { recorderFailed = true; setError('Ошибка записи микрофона. Будут сохранены доступные данные.'); };
      full.onstop = () => {
        const finalElapsed = recordingStartedAt.current === null ? recordingElapsed.current : (Date.now() - recordingStartedAt.current) / 1000;
        recordingElapsed.current = finalElapsed; setRecordingSeconds(finalElapsed);
        setRecording(false); recordingStartedAt.current = null; setFinishing(true);
        const finishController = new AbortController(); finishWithoutText.current = finishController;
        setProcessState({ phase: 'saving', title: 'Завершаем запись', detail: 'Сохраняем аудио и ждём обработки оставшихся фрагментов.' });
        const captureStopped = liveSession?.stop() ?? Promise.resolve();
        input.getTracks().forEach(t => t.stop()); stream.current = null;
        void (async () => {
          await writes;
          if (!saveFailed) {
            const completed = await waitForLiveStop(captureStopped, undefined, finishController.signal);
            if (!completed) setError('Обработка остановлена по вашему выбору. Аудио сохраняется; недостающий текст можно распознать повторно.');
          }
          acceptLive = false;
          await writes;
          if (saveFailed) { setEmergency({ buffer, title, ready: true }); return; }
          const audio = await getRecordingAudio(id);
          if (!audio.size) { setError('Запись завершена, но аудиоданные не сохранились.'); return; }
          item = { id, title, createdAt, audio, segments: [...segments], incomplete: true };
          setSelected(id); setDraft(item); setDirty(false);
          if (!saveFailed && !recorderFailed) {
            const finalized = { ...item, incomplete: false };
            await finalizeRecording(finalized);
            item = finalized; setDraft(finalized);
          }
          await refresh().catch(error => setError(`Запись завершена, но список не обновлён: ${message(error)}`));
        })().catch(error => {
          failStorage(message(error));
          setEmergency({ buffer, title, ready: true });
        }).finally(() => {
          if (finishWithoutText.current === finishController) finishWithoutText.current = null;
          setFinishing(false);
          recordingGuard.current = false;
          setStatus(saveFailed ? 'Запись не сохранена полностью. Скачайте аварийное аудио до закрытия страницы.' : !item?.audio.size ? 'Запись завершена, аудио не получено.' : recorderFailed ? 'Ошибка записи: сохранено только доступное аудио. Проверьте его.' : 'Запись сохранена на устройстве. Проверьте распознанный текст.');
        });
      };
      recordingStartedAt.current = Date.now(); full.start(1000); recordingGuard.current = true; setRecording(true);
      setStatus('Идёт запись. Первый фрагмент будет передан на распознавание примерно через 10 секунд; аудио сохраняется на этом устройстве.');
      liveSession = createLiveSession(emit => startLiveCapture(input, emit), processAudio,
        () => setError('Распознавание не успевает: часть фрагментов пропущена. Полное аудио сохраняется; запустите распознавание повторно после записи.'),
        e => setError(`Ошибка обработки звука: ${message(e)}. Основная запись сохраняется.`),
        progress => {
          setLiveProgress(progress);
          const startedAt = recordingStartedAt.current;
          const elapsed = startedAt === null ? recordingElapsed.current : (Date.now() - startedAt) / 1000;
          const active = startedAt !== null;
          setProcessState({
            phase: active ? 'recording' : 'saving',
            title: active ? `Запись · ${liveProgressTitle(progress)}` : 'Завершаем live-распознавание',
            detail: liveProgressDetail(progress, elapsed),
            ...(active ? { elapsedSeconds: elapsed } : {}),
          });
        });
    } catch (e) { s?.getTracks().forEach(t => t.stop()); setError(message(e)); } finally { starting.current = false; setRequestingMicrophone(false); }
  };
  const save = async () => { if (emergencyRef.current) { setError('Сохранение заблокировано до завершения аварийного экспорта.'); return; } if (!draft) return; setError(''); try { const saved = await draftSaveGuard.save(draft, async snapshot => { if (!snapshot.audio.size) await deleteRecordingAudio(snapshot); else await saveRecording(snapshot); await refresh(); }); if (saved) { setDirty(false); setStatus('Изменения сохранены'); } else { setDirty(true); setStatus('Во время сохранения появились новые изменения. Нажмите «Сохранить» ещё раз.'); } } catch(e) { setError(`Не удалось сохранить: ${message(e)}`); } };
  const remove = async () => { if (emergencyRef.current) { setError('Удаление заблокировано до завершения аварийного экспорта.'); return; } if (!draft || !window.confirm(`Удалить «${draft.title}» вместе с аудио и текстом? Это действие нельзя отменить.`)) return; try { await deleteRecording(draft.id); setDraft(null); setSelected(null); setDirty(false); await refresh(); setStatus('Запись удалена'); } catch(e) { setError(message(e)); } };
  const run = async () => { if (!draft || busy || !draft.audio.size || modelState.phase !== 'ready') return; if (draft.segments.length && !window.confirm('Заменить текущий текст результатом распознавания?')) return; setError(''); setBusy(true); setProcessState({ phase: 'initializing', title: 'Подготавливаем аудио', detail: 'Проверяем формат и длительность. Длинные M4A обрабатываются по частям.' }); const abort = new AbortController(); controller.current = abort; try { const result = await transcribe(draft.audio, { model, diarize: autoSpeakers, signal: abort.signal, onProgress: p => { if (p.phase === 'transcribing') setStatus(`Распознавание: ${Math.round(p.progress * 100)}%`); else setProcessState(progressViewForModel(p, modelName(model))); } }); const segments: Segment[] = result.segments.map(s => ({ id: uid(), text: s.text, start: s.start, end: s.end, speaker: s.speaker ?? 'Неизвестный спикер' })); if (!segments.length && result.text) segments.push({ id: uid(), text: result.text, speaker: 'Неизвестный спикер' }); setDraft({ ...draft, segments }); markDraftDirty(); setStatus(autoSpeakers ? (result.diarization === 'unavailable' ? 'Распознавание завершено. Автоматическое разделение не удалось; имена можно указать вручную. Сохраните изменения.' : result.segments.some(s => !s.speaker) ? 'Распознавание завершено. Некоторые спикеры не определены; уточните имена вручную и сохраните правки.' : 'Распознавание завершено. Проверьте определённых спикеров и имена, затем сохраните изменения.') : 'Распознавание завершено. Сохраните изменения.'); } catch(e) { const detail = abort.signal.aborted ? 'Распознавание отменено. Исходное аудио и текст не изменены.' : `Ошибка распознавания: ${message(e)}. Аудио и текущий текст сохранены; повторите обработку. Если ошибка декодирования повторяется, попробуйте другой браузер.`; setError(detail); setProcessState({ phase: abort.signal.aborted ? 'attention' : 'error', title: abort.signal.aborted ? 'Распознавание отменено' : 'Не удалось распознать аудио', detail }); } finally { controller.current = null; setBusy(false); } };
  const exportCurrentProject = async () => {
    if (!draft) return;
    setProcessState({ phase: 'saving', title: 'Подготавливаем файл проекта' });
    try {
      const json = await exportProject(draft);
      download(new Blob([json], { type: 'application/json' }), `${draft.title || 'project'}.psixotim.json`);
      setProcessState({ phase: 'attention', title: 'Браузеру передан файл проекта', detail: 'Проверьте загрузки браузера и сохраните файл в нужной папке.' });
    } catch (e) { setError(message(e)); setProcessState({ phase: 'error', title: 'Не удалось подготовить проект', detail: message(e) }); }
  };
  const importProjectFile = async (file: File) => {
    if (file.size > MAX_ARCHIVE_CHARS * 4) throw new Error('Файл проекта слишком большой.');
    setProcessState({ phase: 'saving', title: 'Импортируем проект', detail: 'Проверяем файл и сохраняем отдельную копию.' });
    try {
      const item = await importProject(await file.text());
      await refresh(); setSelected(item.id); setDraft(item); setDirty(false);
      setProcessState({ phase: 'done', title: 'Проект импортирован как новая запись' });
    } catch (e) { setProcessState({ phase: 'error', title: 'Не удалось импортировать проект', detail: message(e) }); throw e; }
  };
  const chooseProjectDirectory = async () => {
    const picker = (window as Window & { showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<ProjectDirectory> }).showDirectoryPicker;
    if (!picker) { setError('Этот браузер не поддерживает выбор папки. Используйте «Открыть файл проекта» и «Скачать проект».'); return; }
    try {
      const directory = await picker.call(window, { mode: 'readwrite' });
      const entries = await listDirectoryProjects(directory);
      setProjectDirectory(directory); setDirectoryFiles(entries); setFolderFile(''); setError('');
      setProcessState({ phase: 'attention', title: `Папка: ${directory.name}`, detail: 'Папка выбрана на время этой вкладки. Нажмите «Сохранить в папку», чтобы создать файл проекта.' });
    } catch (e) { if (!(e instanceof DOMException && e.name === 'AbortError')) setError(`Не удалось открыть папку: ${message(e)}`); }
  };
  const saveToProjectDirectory = async () => {
    if (!draft || !projectDirectory) return;
    setProcessState({ phase: 'saving', title: 'Сохраняем проект в папку' });
    try {
      const filename = await saveProjectInDirectory(projectDirectory, draft.title, await exportProject(draft));
      setProcessState({ phase: 'done', title: 'Файл проекта записан и проверен', detail: `${projectDirectory.name} / ${filename}` });
      try {
        const entries = await listDirectoryProjects(projectDirectory);
        setDirectoryFiles(entries); setFolderFile(filename);
      } catch (e) { setError(`Файл ${filename} сохранён, но список папки не обновлён: ${message(e)}`); }
    } catch (e) { setError(`Не удалось сохранить проект в папку: ${message(e)}`); setProcessState({ phase: 'error', title: 'Проект не сохранён в папку', detail: message(e) }); }
  };
  const openFromProjectDirectory = async () => {
    const file = directoryFiles.find(entry => entry.name === folderFile);
    if (!file || !canLeave()) return;
    try { await importProjectFile(await file.getFile()); } catch (e) { setError(message(e)); }
  };
  const renameMatchingSpeaker = (segment: Segment) => {
    if (!draft) return;
    const name = window.prompt(`Новое имя для всех фрагментов «${segment.speaker}»:`, segment.speaker);
    if (name === null) return;
    if (!name.trim()) { setError('Имя спикера не может быть пустым.'); return; }
    setDraft({ ...draft, segments: renameSpeaker(draft.segments, segment.id, name.trim(), 'all') });
    markDraftDirty();
    setStatus('Имя изменено во всех совпадающих фрагментах. Сохраните изменения.');
  };
  const updateSegment = (id: string, patch: Partial<Segment>) => { if (!draft) return; setDraft({ ...draft, segments: draft.segments.map(s => s.id === id ? { ...s, ...patch } : s) }); markDraftDirty(); };
  const splitAtCursor = (segment: Segment) => { if (!draft) return; const box = document.getElementById(`segment-text-${segment.id}`) as HTMLTextAreaElement | null; if (!box) return; const next = splitSegmentAt(draft.segments, segment.id, box.selectionStart, uid()); if (next.length === draft.segments.length) { setError("Поставьте курсор внутри текста, в месте смены спикера."); box.focus(); return; } setDraft({ ...draft, segments: next }); markDraftDirty(); setError(""); setStatus("Фрагмент разделён. Выберите имя нового спикера и сохраните правки."); };
  const liveSpeakerNumbers = numberSpeakers(liveText);
  const draftSpeakerNumbers = numberSpeakers(draft?.segments ?? []);
  const speakerNames = [...new Set((draft?.segments ?? []).map(s => s.speaker.trim()).filter(Boolean))];
  const emergencyPanel = emergency && <section role="alert"><h2>Аварийное аудио не сохранено полностью</h2><p>Часть записи находится только в памяти и исчезнет при закрытии или перезагрузке. Скачайте файл и проверьте его воспроизведение и загрузку. Если сохранённый префикс недоступен или повреждён, полный экспорт будет отменён.</p><button disabled={!emergency.ready} onClick={() => void (async () => { try { const audio = await emergency.buffer.export(); download(audio, `${emergency.title}.webm`); setError('Файл передан браузеру. Проверьте загрузку и воспроизведение; память будет потеряна при закрытии.'); } catch (e) { setError(`Не удалось экспортировать полное аудио: ${message(e)}. Не закрывайте страницу.`); } })()}>Скачать аварийное аудио</button><button disabled={!emergency.ready} onClick={() => { if (window.confirm('Убедитесь, что файл скачан и воспроизводится. Отказаться от аварийной копии в памяти?')) { emergencyRef.current = false; setEmergency(null); } }}>Отказаться от копии в памяти</button></section>;
  return <div className="layout"><div className="drawer-launchers" aria-label="Инструменты транскрибатора"><img className="workspace-logo" src={`${import.meta.env.BASE_URL}psixotim-logo.svg`} alt="PsixoTim"/><div className="utility-actions" role="group" aria-label="Рабочие инструменты"><button type="button" className="tool-launcher" aria-controls="tool-drawer" aria-haspopup="dialog" aria-expanded={toolDrawer === 'settings'} onClick={event => openToolDrawer('settings', event.currentTarget)}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/></svg><span>Настройки</span></button><button id="saves-launcher" type="button" className="tool-launcher" aria-controls="tool-drawer" aria-haspopup="dialog" aria-expanded={toolDrawer === 'saves'} onClick={event => openToolDrawer('saves', event.currentTarget)}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 11h18"/></svg><span>Сохранение</span></button></div></div><dialog ref={toolDialogRef} id="tool-drawer" className="tool-dialog" aria-labelledby="tool-drawer-title" onClose={() => setToolDrawer(null)} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); closeToolDrawer(); } }} onClick={event => { if (event.target === event.currentTarget) closeToolDrawer(); }}><div className="tool-dialog-head"><h2 id="tool-drawer-title">{toolDrawer === 'settings' ? 'Настройки' : 'Сохранение'}</h2><button type="button" className="tool-dialog-close" onClick={closeToolDrawer}>Закрыть</button></div>{toolDrawer === 'settings' && <aside className="sidebar settings-panel"><div className="brand"><img className="brand-logo" src={`${import.meta.env.BASE_URL}psixotim-logo.svg`} alt="PsixoTim"/><small>Локальная расшифровка</small></div><div className="workspace-heading"><div><p className="eyebrow">ВАШЕ РАБОЧЕЕ ПРОСТРАНСТВО</p><h1>Расшифровка аудио</h1><p className="muted">Записывайте, редактируйте и сохраняйте текст локально.</p></div><span className="localbadge">● На устройстве · Сборка {BUILD_NUMBER}</span></div><details className="tool-disclosure model-selector"><summary>Модель: {modelName(model)} <span>Изменить</span></summary><label>Модель распознавания <select aria-label="Модель распознавания" value={model} disabled={busy || recording || finishing || requestingMicrophone} onChange={e => setModel(e.target.value as ModelChoice)}><option value="gigaam-v3-ctc">GigaAM v3 CTC (по умолчанию)</option><option value="Xenova/whisper-small">Whisper small (запасной вариант)</option></select></label><p className="muted">{model === DEFAULT_MODEL ? "GigaAM: без автоматической пунктуации. Разделение спикеров можно включить при распознавании файла. При ошибке выберите Whisper вручную; автоматического переключения нет." : "Whisper: автоматическое разделение спикеров при распознавании файла экспериментальное. При живой записи назначайте имена вручную."} Модель загружается из сети; аудио обрабатывается в браузере.</p></details><details className="tool-disclosure model-help"><summary>О модели и хранении</summary><p>Модель загружается из сети и запускается на этом устройстве. GigaAM загружает около 225 МБ — это объём загрузки, не оценка оперативной памяти; браузер может очистить кэш. Аудио и текст сохраняются в браузерном хранилище этого устройства.</p></details></aside>}{toolDrawer === 'saves' && <aside className="sidebar saves-panel"><details className="tool-disclosure"><summary>Локальные проекты</summary><ProjectPanel onOpen={select} disabled={busy || recording || finishing || requestingMicrophone}/></details><details className="tool-disclosure"><summary>Резервная копия</summary><BackupPanel disabled={busy || recording || finishing || requestingMicrophone} onRestored={refresh}/></details><details className="tool-disclosure"><summary>Файлы проекта</summary><section className="project-tools" aria-label="Файлы проектов"><strong>Файлы проектов</strong><button className="secondary" disabled={busy || recording || finishing || requestingMicrophone} onClick={() => void chooseProjectDirectory()}>📁 {projectDirectory ? 'Сменить папку' : 'Выбрать папку'}</button>{projectDirectory && <><small>Папка: {projectDirectory.name}. Выбор действует до закрытия вкладки.</small><button className="secondary" disabled={!draft || busy || recording || finishing || requestingMicrophone} onClick={() => void saveToProjectDirectory()}>Сохранить проект в папку</button><label>Проекты в папке<select aria-label="Проекты в папке" value={folderFile} onChange={e => setFolderFile(e.target.value)}><option value="">Выберите проект</option>{directoryFiles.map(file => <option key={file.name} value={file.name}>{file.name}</option>)}</select></label><button className="secondary" disabled={!folderFile || busy || recording || finishing || requestingMicrophone} onClick={() => void openFromProjectDirectory()}>Открыть выбранный проект</button></>}<button className="secondary" disabled={!draft || busy || recording || finishing || requestingMicrophone} onClick={() => void exportCurrentProject()}>Скачать проект файлом</button><label className={`button secondary ${recording || busy || finishing || requestingMicrophone ? 'disabled' : ''}`}>Открыть файл проекта<input type="file" accept=".json,application/json" disabled={recording || busy || finishing || requestingMicrophone} onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (!file || !canLeave()) return; setError(''); void importProjectFile(file).catch(err => setError(message(err))); }}/></label><small>Проект содержит текущие аудио и текст. Сохранение в папку создаёт новую копию; автоматической синхронизации нет.</small></section></details><details className="tool-disclosure recordings-disclosure"><summary>Мои записи <span>{items.length}</span></summary><nav aria-label="Записи">{items.length === 0 && <p className="empty-side">Здесь появятся ваши записи</p>}{items.map(item => <button key={item.id} className={`item ${selected === item.id ? 'active' : ''}`} disabled={busy || recording || finishing || requestingMicrophone} onClick={() => select(item)}><span className="itemicon">♫</span><span><b>{item.title}{item.incomplete ? ' · запись прервана' : ''}</b><small>{new Date(item.createdAt).toLocaleString('ru-RU')}</small></span></button>)}</nav></details><div className="privacy">🔒 Данные хранятся в браузере на этом устройстве</div></aside>}</dialog><main data-capture-state={finishing ? 'finishing' : recording ? 'recording' : 'idle'}>{emergencyPanel}<ProcessProgress state={processState} onRetry={modelState.phase === 'error' ? () => void loadModel(model) : undefined}/><section className="capture"><div className="capture-copy"><div className="studio-kicker"><span className="studio-indicator" aria-hidden="true"></span> ЛОКАЛЬНАЯ СТУДИЯ</div><h2>Новая запись</h2><p className="muted">Запишите голос или выберите аудиофайл.</p><div className="studio-path" aria-label="Как это работает"><span><b>01</b> Аудио</span><i aria-hidden="true"></i><span><b>02</b> Текст</span><i aria-hidden="true"></i><span><b>03</b> Сохранение</span></div></div><div className="actions"><button className={recording ? 'danger primary' : 'primary'} disabled={busy || finishing || requestingMicrophone || (!recording && modelState.phase !== 'ready')} onClick={() => { if (!recording) { void start(); return; } const current = recorder.current; if (current?.state === 'recording') { setFinishing(true); current.stop(); } }}><span className="record-key" aria-hidden="true">{recording || finishing ? <svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/></svg> : <svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3M9 22h6"/></svg>}</span><span>{finishing ? 'Обработка…' : recording ? 'Остановить' : 'Записать'}</span></button><label className={`button secondary ${recording || busy || finishing || requestingMicrophone ? 'disabled' : ''}`}><svg className="upload-key" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg><span>Загрузить файл</span><input type="file" accept="audio/*,video/*" disabled={recording || busy || finishing || requestingMicrophone} onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (!file || !canLeave()) return; setError(''); void add(file, file.name).catch(err => setError(message(err))); }}/></label></div></section>{recording && <section className="recording-dock" aria-label="Запись и уровень микрофона"><div className="recording-clock" aria-label="Время записи">● Запись <time>{formatElapsed(recordingSeconds)}</time></div>{stream.current && <MicrophoneMonitor input={stream.current}/>}</section>}{(recording || finishing) && <section className="editor live-panel" aria-label="Распознавание во время записи"><div className="live-heading"><h2>Распознавание</h2></div>{finishing ? <p className="muted">Обрабатываем оставшиеся фрагменты. Можно дождаться текста или сохранить аудио отдельно.</p> : <details className="live-help"><summary>Как работает распознавание</summary><p className="muted">Первый фрагмент отправляется примерно через 10 секунд. Обработка требует времени, поэтому текст может немного отставать.</p></details>}<LiveRecognitionStatus progress={liveProgress} elapsedSeconds={recordingSeconds}/><div className="live-text" aria-live="polite">{liveText.length ? liveText.map((segment, i) => <p key={segment.id}><strong className="live-speaker">Спикер {liveSpeakerNumbers[i]} · {segment.speaker}</strong><br/>{stamp(segment.start)}{segment.end != null ? ` — ${stamp(segment.end)}` : ''} {segment.text}</p>) : <p>Слушаем и готовим первый фрагмент…</p>}</div>{finishing && <button className="secondary" onClick={() => finishWithoutText.current?.abort()}>Сохранить аудио, не ждать текст</button>}</section>}{error && <div role="alert" className="error">{error}</div>}{!draft ? <section className="blank"><div className="blankicon" aria-hidden="true"><svg viewBox="0 0 40 40"><rect x="6" y="6" width="28" height="28" rx="8"/><path d="M11 15h18M11 20h15M11 25h9"/></svg></div><div className="blank-copy"><h2>Здесь появится текст</h2><p>После записи или загрузки аудио сможете редактировать фрагменты, имена спикеров и сохранить результат.</p></div><span className="blank-tag">Работа на устройстве</span></section> : <section className="editor"><div className="editorhead"><div><p className="eyebrow">ЗАПИСЬ</p><label className="sr-only" htmlFor="title">Название записи</label><input id="title" className="title" value={draft.title} disabled={busy || recording || finishing || requestingMicrophone} onChange={e => { setDraft({ ...draft, title: e.target.value }); markDraftDirty(); }}/><p className="muted">{new Date(draft.createdAt).toLocaleString('ru-RU')} · {dirty ? 'Есть несохранённые изменения' : 'Сохранено на устройстве'}</p></div><button className="textdanger" disabled={busy || recording || finishing || requestingMicrophone} onClick={() => void remove()}>Удалить запись</button></div>{(() => { const audioStatus = recordingAudioStatus(draft, recording, finishing); return audioStatus ? <p className="muted" role="status">{audioStatus}</p> : <audio controls src={audioUrl || undefined} preload="metadata">Ваш браузер не поддерживает воспроизведение аудио.</audio>; })()}
  <div className="actions"><button className="textdanger" disabled={busy || recording || finishing || requestingMicrophone || !draft.audio.size} onClick={() => { if (window.confirm('Удалить аудио? Текст останется. Сохраните изменения.')) { setDraft({ ...draft, audio: new Blob() }); markDraftDirty(); } }}>Удалить аудио</button><button className="textdanger" disabled={busy || recording || finishing || requestingMicrophone || !draft.segments.length} onClick={() => { if (window.confirm('Удалить весь текст? Аудио останется. Сохраните изменения.')) { setDraft({ ...draft, segments: [] }); markDraftDirty(); } }}>Удалить текст</button></div><div className="transcripthead"><div><h2>Транскрипция</h2><p className="muted">Текст и имена спикеров можно редактировать вручную</p></div><div className="actions transcript-recognition-actions"><label className="auto-speakers"><input type="checkbox" checked={autoSpeakers} disabled={busy || recording || finishing || requestingMicrophone} onChange={e => setAutoSpeakers(e.target.checked)}/> Определять спикеров (экспериментально)</label>{busy ? <button className="secondary" onClick={() => controller.current?.abort()}>Отменить</button> : <button className="secondary" disabled={recording || finishing || requestingMicrophone || !draft.audio.size || modelState.phase !== 'ready'} onClick={() => void run()}>✦ Распознать</button>}</div></div><div className="actions transcript-save-actions" role="group" aria-label="Сохранение и экспорт транскрипции"><button className="secondary" onClick={() => download(new Blob([formatTranscriptText(draft.segments)], { type: 'text/plain;charset=utf-8' }), `${draft.title || 'transcript'}.txt`)}>↓ Экспорт текста</button><button className="secondary" disabled={!draft.audio.size} onClick={() => download(draft.audio, draft.title || 'audio')}>↓ Аудио</button><button className="primary" disabled={!dirty || busy || recording || finishing || requestingMicrophone} onClick={() => void save()}>Сохранить правки в браузере</button></div><div className="speaker-summary"><span>Спикеры: {speakerNames.length}</span><span>Выберите существующее имя или введите новое. Разделите смешанный фрагмент по курсору. Авторазделение загружает дополнительные локальные модели и занимает больше времени, особенно на длинных записях.</span></div><datalist id="speaker-names">{speakerNames.map(name => <option value={name} key={name}/>)}</datalist>{draft.segments.length === 0 ? <div className="textempty">Текста пока нет. Запустите распознавание или добавьте фрагмент вручную.</div> : draft.segments.map((seg, i) => <div className="segment" key={seg.id}><div className="segmentmeta"><label><span>Спикер {draftSpeakerNumbers[i]}</span> <input aria-label={`Имя спикера ${draftSpeakerNumbers[i]} фрагмента ${i+1}`} disabled={busy || recording || finishing || requestingMicrophone} list="speaker-names" value={seg.speaker} onChange={e => updateSegment(seg.id, { speaker: e.target.value })}/></label><button className="secondary rename-speaker" disabled={busy || recording || finishing || requestingMicrophone} onClick={() => renameMatchingSpeaker(seg)} aria-label={`Переименовать все фрагменты спикера ${seg.speaker}`}>Переименовать все</button><span>{stamp(seg.start)}{seg.end != null ? ` — ${stamp(seg.end)}` : ''}</span><button className="delete-segment" disabled={busy || recording || finishing || requestingMicrophone} onClick={() => { setDraft({ ...draft, segments: draft.segments.filter(s => s.id !== seg.id) }); markDraftDirty(); }} aria-label={`Удалить фрагмент ${i+1}`}>×</button></div><textarea id={`segment-text-${seg.id}`} aria-label={`Текст фрагмента ${i+1}`} disabled={busy || recording || finishing || requestingMicrophone} value={seg.text} onChange={e => updateSegment(seg.id, { text: e.target.value })}/><button type="button" className="secondary speaker-split" disabled={busy || recording || finishing || requestingMicrophone || seg.text.trim().length < 2} onClick={() => splitAtCursor(seg)}>✂ Разделить по курсору</button></div>)}<div className="footeractions"><button className="secondary" disabled={busy || recording || finishing || requestingMicrophone} onClick={() => { setDraft({ ...draft, segments: [...draft.segments, { id: uid(), speaker: 'Спикер 1', text: '' }] }); markDraftDirty(); }}>＋ Добавить фрагмент</button></div></section>}<p className="footnote">Удаление данных браузера может удалить записи. Экспортируйте важные файлы.</p></main></div>;
}
