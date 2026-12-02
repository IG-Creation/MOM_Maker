import { AlertTriangle, RefreshCw, RotateCcw, X } from 'lucide-react';
import type { MeetingSession } from '../types/mom';
import { formatHumanDuration } from '../utils/time';

interface RecoveryBannerProps {
  interruptedSessions: MeetingSession[];
  onRecoverSession: (session: MeetingSession) => void;
  onDismissInterrupted: (sessionId: string) => void;
  captureError: string | null;
  isMissingAudioError: boolean;
  onRetryCaptureWithAudio: () => void;
  onFallbackMicOnly: () => void;
  onDismissError: () => void;
}

export function RecoveryBanner({
  interruptedSessions,
  onRecoverSession,
  onDismissInterrupted,
  captureError,
  isMissingAudioError,
  onRetryCaptureWithAudio,
  onFallbackMicOnly,
  onDismissError
}: RecoveryBannerProps) {
  if (interruptedSessions.length === 0 && !captureError) {
    return null;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }} className="no-print">
      {interruptedSessions.map((session) => (
        <div key={session.id} className="alert alert-warning" role="alert">
          <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
            <div>
              <strong>Interrupted meeting recovered:</strong> &ldquo;{session.title}&rdquo; (
              {formatHumanDuration(session.durationSec)} saved safely in IndexedDB). You can
              resume or draft your MOM immediately without losing any audio segments.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
            <button
              type="button"
              className="btn btn-warning btn-sm"
              onClick={() => onRecoverSession(session)}
            >
              <RotateCcw size={14} /> Open Recovered Meeting
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="Dismiss recovered meeting"
              onClick={() => onDismissInterrupted(session.id)}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      ))}

      {captureError && (
        <div className="alert alert-danger" role="alert">
          <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
            <div>
              <strong>{isMissingAudioError ? 'Meeting Audio Not Shared' : 'Capture Error'}:</strong>{' '}
              {captureError}
              {isMissingAudioError && (
                <div style={{ marginTop: '6px', fontSize: '12px', opacity: 0.92 }}>
                  Tip: In the browser sharing dialog, choose <strong>Browser Tab</strong> (for
                  Google Meet / Teams Web) or <strong>Entire Screen</strong> (for Teams Desktop /
                  Zoom) and switch ON <strong>Share audio / Share system audio</strong>.
                </div>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexShrink: 0, flexWrap: 'wrap' }}>
            {isMissingAudioError && (
              <>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={onRetryCaptureWithAudio}
                >
                  <RefreshCw size={14} /> Retry with Audio
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={onFallbackMicOnly}
                >
                  Continue Mic Only
                </button>
              </>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="Dismiss capture error"
              onClick={onDismissError}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
