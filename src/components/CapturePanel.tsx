import { useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  FileAudio,
  FileText,
  Mic,
  MicOff,
  MonitorSpeaker,
  Pause,
  Play,
  Radio,
  Sparkles,
  Square
} from 'lucide-react';
import type {
  AudioCaptureMode,
  AudioSegmentRecord,
  BookmarkCategory,
  CaptureDiagnostics,
  MeetingPlatform,
  MeetingSession,
  MomTemplateId
} from '../types/mom';
import { MOM_TEMPLATES } from '../services/momEngine';
import { formatBytes, formatDuration } from '../utils/time';

interface CapturePanelProps {
  session: MeetingSession;
  segments: AudioSegmentRecord[];
  isRecording: boolean;
  isPaused: boolean;
  isGenerating: boolean;
  diagnostics: CaptureDiagnostics;
  liveInterimText?: string;
  onUpdateSession: (patch: Partial<MeetingSession>) => void;
  onStartRecording: () => void;
  onPauseRecording: () => void;
  onResumeRecording: () => void;
  onStopAndDraft: () => void;
  onToggleMicMute: () => void;
  onAddBookmark: (category: BookmarkCategory, text: string) => void;
  onOpenTranscriptTab: () => void;
  onOpenMomTab: () => void;
}

const PLATFORMS: MeetingPlatform[] = [
  'Microsoft Teams',
  'Google Meet',
  'Zoom',
  'Webex',
  'Slack / Discord',
  'In-Person / Other'
];

function getPlatformTip(platform: MeetingPlatform, mode: AudioCaptureMode): string {
  if (mode === 'mic_only') {
    return 'Microphone Only captures room audio and your voice. Ideal for in-person meetings or laptop speaker audio.';
  }
  if (mode === 'upload' || mode === 'transcript_only') {
    return 'Switch to the Transcript & Audio tab to upload a meeting recording or paste existing notes/transcripts.';
  }
  switch (platform) {
    case 'Microsoft Teams':
      return 'Teams Desktop app: select "Entire Screen" in the popup and turn ON "Share system audio". Teams Web: select the Teams browser tab and check "Share tab audio".';
    case 'Google Meet':
      return 'Select the Google Meet browser tab in the picker and verify "Also share tab audio" is toggled ON.';
    case 'Zoom':
      return 'Zoom Desktop app: select "Entire Screen" and turn ON "Share system audio". Zoom Web: choose the Zoom tab and check "Share tab audio".';
    default:
      return 'Choose either the meeting browser tab ("Share tab audio") or Entire Screen ("Share system audio") so all participants are captured clearly.';
  }
}

export function CapturePanel({
  session,
  segments,
  isRecording,
  isPaused,
  isGenerating,
  diagnostics,
  liveInterimText,
  onUpdateSession,
  onStartRecording,
  onPauseRecording,
  onResumeRecording,
  onStopAndDraft,
  onToggleMicMute,
  onAddBookmark,
  onOpenTranscriptTab,
  onOpenMomTab
}: CapturePanelProps) {
  const [bookmarkCategory, setBookmarkCategory] = useState<BookmarkCategory>('key_point');
  const [bookmarkText, setBookmarkText] = useState('');

  const totalAudioBytes = segments.reduce((sum, s) => sum + s.sizeBytes, 0);
  const transcribedCount = segments.filter((s) => s.status === 'transcribed').length;
  const activeCapture = isRecording || isPaused;

  const submitBookmark = () => {
    const trimmed = bookmarkText.trim();
    if (!trimmed) return;
    onAddBookmark(bookmarkCategory, trimmed);
    setBookmarkText('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      {/* Meeting Metadata Card */}
      <section className="card">
        <div className="card-title">
          <span>Meeting Details &amp; Template</span>
        </div>

        <div className="grid-3">
          <div className="field">
            <label htmlFor="meeting-title">Meeting Title</label>
            <input
              id="meeting-title"
              type="text"
              className="input"
              value={session.title}
              onChange={(e) => onUpdateSession({ title: e.target.value })}
              placeholder="e.g., Q4 Architecture & Release Planning"
            />
          </div>

          <div className="field">
            <label htmlFor="meeting-platform">Meeting Platform</label>
            <select
              id="meeting-platform"
              className="select"
              value={session.platform}
              onChange={(e) =>
                onUpdateSession({ platform: e.target.value as MeetingPlatform })
              }
            >
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="meeting-template">MOM Style Template</label>
            <select
              id="meeting-template"
              className="select"
              value={session.template}
              onChange={(e) =>
                onUpdateSession({ template: e.target.value as MomTemplateId })
              }
            >
              {(Object.keys(MOM_TEMPLATES) as MomTemplateId[]).map((tpl) => (
                <option key={tpl} value={tpl}>
                  {MOM_TEMPLATES[tpl].label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid-2" style={{ marginTop: '14px' }}>
          <div className="field">
            <label htmlFor="meeting-attendees">Attendees (comma-separated, helps assign owners)</label>
            <input
              id="meeting-attendees"
              type="text"
              className="input"
              value={session.attendeesText}
              onChange={(e) => onUpdateSession({ attendeesText: e.target.value })}
              placeholder="e.g., Priya Nair, Arjun Mehta, Elena Ross"
            />
          </div>

          <div className="field">
            <label htmlFor="meeting-agenda">Agenda / Meeting Objectives (optional)</label>
            <input
              id="meeting-agenda"
              type="text"
              className="input"
              value={session.agenda}
              onChange={(e) => onUpdateSession({ agenda: e.target.value })}
              placeholder="e.g., Sprint review, database scaling, client rollout timeline"
            />
          </div>
        </div>
      </section>

      {/* Audio Source Picker */}
      <section className="card">
        <div className="card-title">
          <MonitorSpeaker size={17} />
          <span>Audio Capture Mode</span>
        </div>

        <div className="source-grid">
          <button
            type="button"
            disabled={activeCapture}
            className={`source-card ${session.captureMode === 'meeting_and_mic' ? 'active' : ''}`}
            onClick={() => onUpdateSession({ captureMode: 'meeting_and_mic' })}
          >
            <MonitorSpeaker size={16} color="#60a5fa" />
            <span className="source-card-title">Meeting + Mic</span>
            <span className="source-card-desc">
              Captures Teams/Meet/Zoom audio AND your microphone together.
            </span>
          </button>

          <button
            type="button"
            disabled={activeCapture}
            className={`source-card ${session.captureMode === 'meeting_only' ? 'active' : ''}`}
            onClick={() => onUpdateSession({ captureMode: 'meeting_only' })}
          >
            <Radio size={16} color="#34d399" />
            <span className="source-card-title">Meeting Audio Only</span>
            <span className="source-card-desc">
              Captures remote participants from tab/system audio without mic.
            </span>
          </button>

          <button
            type="button"
            disabled={activeCapture}
            className={`source-card ${session.captureMode === 'mic_only' ? 'active' : ''}`}
            onClick={() => onUpdateSession({ captureMode: 'mic_only' })}
          >
            <Mic size={16} color="#c084fc" />
            <span className="source-card-title">Microphone Only</span>
            <span className="source-card-desc">
              Best for in-person conference rooms or single-speaker voice notes.
            </span>
          </button>

          <button
            type="button"
            disabled={activeCapture}
            className={`source-card ${session.captureMode === 'upload' ? 'active' : ''}`}
            onClick={() => {
              onUpdateSession({ captureMode: 'upload' });
              onOpenTranscriptTab();
            }}
          >
            <FileAudio size={16} color="#fbbf24" />
            <span className="source-card-title">Upload Recording</span>
            <span className="source-card-desc">
              Import multi-hour .mp3, .wav, .mp4, .m4a or .webm recordings.
            </span>
          </button>

          <button
            type="button"
            disabled={activeCapture}
            className={`source-card ${session.captureMode === 'transcript_only' ? 'active' : ''}`}
            onClick={() => {
              onUpdateSession({ captureMode: 'transcript_only' });
              onOpenTranscriptTab();
            }}
          >
            <FileText size={16} color="#94a3b8" />
            <span className="source-card-title">Paste Transcript</span>
            <span className="source-card-desc">
              Paste raw Teams/Meet/Zoom transcript or notes and draft MOM.
            </span>
          </button>
        </div>

        <div className="alert alert-info" style={{ marginTop: '12px' }}>
          <div>
            <strong>{session.platform} Guide:</strong>{' '}
            {getPlatformTip(session.platform, session.captureMode)}
          </div>
        </div>
      </section>

      {/* Live Listening Cockpit */}
      <section className="cockpit">
        <div className="cockpit-top">
          <div className="timer-block">
            <div
              className={`rec-dot ${isRecording ? 'live' : isPaused ? 'paused' : ''}`}
              aria-hidden="true"
            />
            <div>
              <div className="timer-readout" data-testid="meeting-timer">
                {formatDuration(session.durationSec)}
              </div>
              <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                {isRecording
                  ? `Listening (${diagnostics.sourceLabel || session.captureMode})`
                  : isPaused
                    ? 'Paused — audio chunks preserved'
                    : segments.length > 0
                      ? `${segments.length} audio segment(s) • ${formatBytes(totalAudioBytes)} stored locally`
                      : 'Ready — click Start Listening when your meeting begins'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            {!activeCapture ? (
              <>
                <button
                  type="button"
                  className="btn btn-success btn-lg"
                  onClick={() => {
                    if (
                      session.captureMode === 'upload' ||
                      session.captureMode === 'transcript_only'
                    ) {
                      onOpenTranscriptTab();
                    } else {
                      onStartRecording();
                    }
                  }}
                  disabled={isGenerating}
                >
                  <Play size={17} />
                  {session.captureMode === 'upload' || session.captureMode === 'transcript_only'
                    ? 'Open Transcript & Upload'
                    : segments.length > 0
                      ? 'Resume New Capture'
                      : 'Start Listening'}
                </button>
                {(segments.length > 0 ||
                  session.transcriptLines.length > 0 ||
                  session.rawTranscriptText.trim() !== '' ||
                  session.quickNotes.trim() !== '') && (
                  <button
                    type="button"
                    className="btn btn-primary btn-lg"
                    onClick={onStopAndDraft}
                    disabled={isGenerating}
                  >
                    <Sparkles size={17} /> Draft Full MOM
                  </button>
                )}
              </>
            ) : (
              <>
                {isPaused ? (
                  <button type="button" className="btn btn-success" onClick={onResumeRecording}>
                    <Play size={16} /> Resume
                  </button>
                ) : (
                  <button type="button" className="btn btn-warning" onClick={onPauseRecording}>
                    <Pause size={16} /> Pause
                  </button>
                )}

                {diagnostics.hasMicAudio && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={onToggleMicMute}
                  >
                    {diagnostics.micMuted ? <MicOff size={16} /> : <Mic size={16} />}
                    {diagnostics.micMuted ? 'Unmute Mic' : 'Mute Mic'}
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-danger btn-lg"
                  onClick={onStopAndDraft}
                  disabled={isGenerating}
                >
                  <Square size={15} /> Stop &amp; Create MOM
                </button>
              </>
            )}
          </div>
        </div>

        {/* Dual-Channel Live Audio Meters */}
        <div className="meters-grid">
          <div className="meter-box">
            <div className="meter-head">
              <span>Meeting / System Audio</span>
              <span>
                {activeCapture
                  ? diagnostics.hasMeetingAudio
                    ? `${Math.round(diagnostics.meetingLevel * 100)}%`
                    : 'Not active'
                  : 'Idle'}
              </span>
            </div>
            <div className="meter-track">
              <div
                className="meter-fill meeting"
                style={{ width: `${Math.round(diagnostics.meetingLevel * 100)}%` }}
              />
            </div>
          </div>

          <div className="meter-box">
            <div className="meter-head">
              <span>Microphone {diagnostics.micMuted ? '(Muted)' : ''}</span>
              <span>
                {activeCapture
                  ? diagnostics.hasMicAudio
                    ? `${Math.round(diagnostics.micLevel * 100)}%`
                    : 'Not active'
                  : 'Idle'}
              </span>
            </div>
            <div className="meter-track">
              <div
                className="meter-fill mic"
                style={{ width: `${Math.round(diagnostics.micLevel * 100)}%` }}
              />
            </div>
          </div>
        </div>

        {activeCapture && diagnostics.silenceWarning && (
          <div className="alert alert-warning">
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <AlertCircle size={16} />
              <span>
                No audio signal detected for over 35 seconds. Verify the meeting is unmuted and
                &ldquo;Share audio&rdquo; was enabled.
              </span>
            </div>
          </div>
        )}

        {/* Multi-Hour Pipeline Telemetry */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '8px',
            fontSize: '12px',
            color: 'var(--text-secondary)',
            paddingTop: '4px',
            borderTop: '1px solid var(--border-subtle)'
          }}
        >
          <span>
            Chunks Saved: <strong>{segments.length}</strong> • Transcribed:{' '}
            <strong>{transcribedCount}</strong> • Transcript Lines:{' '}
            <strong>{session.transcriptLines.length}</strong>
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onOpenTranscriptTab}
            >
              Inspect Transcript ({session.transcriptLines.length})
            </button>
            {session.mom && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenMomTab}>
                View Drafted MOM
              </button>
            )}
          </div>
        </div>

        {(activeCapture || session.transcriptLines.length > 0 || liveInterimText) && (
          <div
            style={{
              background: 'var(--bg-input)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              padding: '12px 14px'
            }}
          >
            <div
              style={{
                fontSize: '11px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: '#a5b4fc',
                marginBottom: '6px'
              }}
            >
              Live Verbatim Feed (Every Word Captured)
            </div>
            <div style={{ maxHeight: '140px', overflowY: 'auto', fontSize: '12.5px', lineHeight: 1.5 }}>
              {session.transcriptLines.slice(-6).map((line) => (
                <div key={line.id} style={{ marginBottom: '4px' }}>
                  <span className="ts-pill">[{line.timestampLabel}]</span>{' '}
                  <strong style={{ color: '#c4b5fd' }}>{line.speaker}:</strong>{' '}
                  <span style={{ color: line.isInterim ? 'var(--text-muted)' : 'var(--text-primary)' }}>
                    {line.text}
                  </span>
                </div>
              ))}
              {liveInterimText && (
                <div style={{ color: '#7dd3fc', fontStyle: 'italic' }}>
                  Listening now: {liveInterimText}
                </div>
              )}
              {session.transcriptLines.length === 0 && !liveInterimText && (
                <div style={{ color: 'var(--text-muted)' }}>
                  Listening to audio — full verbatim words will stream here continuously every{' '}
                  {session.segmentIntervalSec}s (and live from mic)...
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Live Bookmarks & Scratchpad Notes */}
      <section className="grid-2">
        <div className="card">
          <div className="card-title">
            <Bookmark size={16} />
            <span>Live Moment Bookmarks</span>
          </div>

          <div className="bookmark-chips" style={{ marginBottom: '10px' }}>
            {(
              [
                ['key_point', 'Key Point'],
                ['decision', 'Decision'],
                ['action', 'Action Item'],
                ['risk', 'Risk / Blocker'],
                ['note', 'General Note']
              ] as Array<[BookmarkCategory, string]>
            ).map(([cat, label]) => (
              <button
                key={cat}
                type="button"
                className={`btn btn-sm ${bookmarkCategory === cat ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setBookmarkCategory(cat)}
              >
                {label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              type="text"
              className="input"
              placeholder={`Tag a ${bookmarkCategory.replace('_', ' ')} at ${formatDuration(session.durationSec)}...`}
              value={bookmarkText}
              onChange={(e) => setBookmarkText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submitBookmark();
                }
              }}
            />
            <button type="button" className="btn btn-primary" onClick={submitBookmark}>
              Add
            </button>
          </div>

          <div className="bookmark-list" style={{ marginTop: '12px' }}>
            {session.bookmarks.length === 0 ? (
              <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                Flag key decisions or action items live — they are woven directly into the MOM.
              </div>
            ) : (
              session.bookmarks.map((bm) => (
                <div key={bm.id} className="bookmark-row">
                  <div>
                    <span className="ts-pill">[{bm.timestampLabel}]</span>{' '}
                    <span className="badge badge-indigo">{bm.category}</span>{' '}
                    <span>{bm.text}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <FileText size={16} />
            <span>Meeting Scratchpad Notes</span>
          </div>
          <textarea
            className="textarea"
            rows={6}
            placeholder="Jot down extra context, attendees joining late, links, or exact metrics to emphasize in the MOM..."
            value={session.quickNotes}
            onChange={(e) => onUpdateSession({ quickNotes: e.target.value })}
          />
        </div>
      </section>
    </div>
  );
}
