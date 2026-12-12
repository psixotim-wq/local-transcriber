import type { ProcessProgressView } from './process-progress';
import { formatElapsed, progressRatio } from './process-progress';

type Props = {
  state: ProcessProgressView;
  onRetry?: () => void;
};

const phaseLabel: Record<ProcessProgressView['phase'], string> = {
  checking: 'ПОДГОТОВКА',
  downloading: 'ЗАГРУЗКА МОДЕЛИ',
  initializing: 'ЗАПУСК МОДЕЛИ',
  transcribing: 'РАСПОЗНАВАНИЕ',
  saving: 'СОХРАНЕНИЕ',
  recording: 'ЗАПИСЬ',
  ready: 'ГОТОВО К РАБОТЕ',
  done: 'ГОТОВО',
  attention: 'ТРЕБУЕТСЯ ВНИМАНИЕ',
  error: 'НУЖНО ВНИМАНИЕ',
};

export function ProcessProgress({ state, onRetry }: Props) {
  const ratio = progressRatio(state);
  const isActive = !['ready', 'done', 'attention', 'error'].includes(state.phase);
  const detail = state.phase === 'recording' && state.elapsedSeconds !== undefined
    ? `${state.detail ?? 'Аудио сохраняется локально.'} · ${formatElapsed(state.elapsedSeconds)}`
    : state.phase === 'transcribing' && ratio !== undefined
      ? `${Math.floor(ratio * 100)}% выполнено`
      : state.detail;
  const showProgress = state.phase !== 'error' && state.phase !== 'attention';

  return (
    <section className={`process-panel ${state.phase}`} data-process-phase={state.phase} aria-labelledby="process-title">
      <div className="process-heading">
        <span className="process-mark" aria-hidden="true">{state.phase === 'ready' || state.phase === 'done' ? '✓' : state.phase === 'error' || state.phase === 'attention' ? '!' : '◌'}</span>
        <div className="process-copy">
          <span className="process-eyebrow">{phaseLabel[state.phase]}</span>
          <strong id="process-title" role="status" aria-live="polite" aria-atomic="true">{state.title}</strong>
          {detail && <small>{detail}</small>}
        </div>
        {state.phase === 'error' && onRetry && <button className="secondary process-retry" onClick={onRetry}>Повторить</button>}
      </div>
      {showProgress && (
        <div className="process-meter">
          <progress
            aria-label={state.title}
            max={1}
            {...(ratio === undefined ? {} : { value: ratio })}
          />
          {ratio !== undefined && <span aria-hidden="true">{Math.floor(ratio * 100)}%</span>}
        </div>
      )}
    </section>
  );
}
