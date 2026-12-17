import { liveProgressDetail, liveProgressTitle, type LiveSessionProgress } from './live-progress';

type Props = { progress: LiveSessionProgress; elapsedSeconds: number };

export function LiveRecognitionStatus({ progress, elapsedSeconds }: Props) {
  return (
    <div className="live-recognition">
      <p className="live-recognition-title" role="status" aria-live="polite">{liveProgressTitle(progress)}</p>
      <p className="live-recognition-detail">{liveProgressDetail(progress, elapsedSeconds)}</p>
    </div>
  );
}
