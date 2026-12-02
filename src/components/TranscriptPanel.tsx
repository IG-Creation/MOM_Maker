import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FileAudio,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
  UserCheck
} from 'lucide-react';
import type { AudioSegmentRecord, MeetingSession, TranscriptLine } from '../types/mom';
import { formatBytes, formatDuration, formatTimeRange } from '../utils/time';
import { triggerDownload } from '../services/exportService';
import { normalizeTranscriptLines } from '../services/momEngine';

interface TranscriptPanelProps {
  session: MeetingSession;
  segments: AudioSegmentRecord[];
  isGenerating: boolean;
  isTranscribingBatch: boolean;
  onUploadMedia: (file: File) => void;
  onTranscribeSegment: (segmentId: string) => void;
  onTranscribeAllPending: () => void;
  onUpdateRawTranscript: (rawText: string) => void;
  onUpdateTranscriptLines: (lines: TranscriptLine[]) => void;
  onGenerateMom: () => void;
}

function SegmentAudioPlayer({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState<string>('');

  useEffect(() => {
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);

  if (!url) return null;
  return <audio controls preload="none" src={url} style={{ height: '30px', maxWidth: '210px' }} />;
}

export function TranscriptPanel({
  session,
  segments,
  isGenerating,
  isTranscribingBatch,
  onUploadMedia,
  onTranscribeSegment,
  onTranscribeAllPending,
  onUpdateRawTranscript,
  onUpdateTranscriptLines,
  onGenerateMom
}: TranscriptPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [editMode, setEditMode] = useState(session.transcriptLines.length === 0);
  const [speakerFrom, setSpeakerFrom] = useState('Speaker');
  const [speakerTo, setSpeakerTo] = useState('');

  const effectiveLines = useMemo(
    () => normalizeTranscriptLines(session.transcriptLines, session.rawTranscriptText),
    [session.transcriptLines, session.rawTranscriptText]
  );

  const filteredLines = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return effectiveLines;
    return effectiveLines.filter(
      (l) => l.text.toLowerCase().includes(q) || l.speaker.toLowerCase().includes(q)
    );
  }, [effectiveLines, searchQuery]);

  const uniqueSpeakers = useMemo(
    () => Array.from(new Set(effectiveLines.map((l) => l.speaker).filter(Boolean))),
    [effectiveLines]
  );

  const effectiveSpeakerFrom = uniqueSpeakers.includes(speakerFrom)
    ? speakerFrom
    : (uniqueSpeakers[0] ?? '');

  const pendingSegmentsCount = segments.filter(
    (s) => s.status === 'recorded' || s.status === 'error'
  ).length;

  const rawTextForEditor = useMemo(() => {
    if (session.rawTranscriptText.trim()) return session.rawTranscriptText;
    return effectiveLines
      .map((l) => `[${l.timestampLabel}] ${l.speaker}: ${l.text}`)
      .join('\n');
  }, [session.rawTranscriptText, effectiveLines]);

  const applySpeakerRename = () => {
    const target = speakerTo.trim();
    if (!target || !effectiveSpeakerFrom) return;
    const updated = effectiveLines.map((line) =>
      line.speaker === effectiveSpeakerFrom ? { ...line, speaker: target } : line
    );
    onUpdateTranscriptLines(updated);
    onUpdateRawTranscript(
      updated.map((l) => `[${l.timestampLabel}] ${l.speaker}: ${l.text}`).join('\n')
    );
    setSpeakerFrom(target);
    setSpeakerTo('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      {/* Top Action Bar */}
      <section className="card">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap'
          }}
        >
          <div>
            <h2 className="card-title" style={{ marginBottom: '4px' }}>
              <FileAudio size={18} /> Audio Segments &amp; Full Transcript
            </h2>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              {segments.length} audio segment(s) • {effectiveLines.length} transcript line(s) •{' '}
              {formatDuration(session.durationSec)} total
            </div>
          </div>

          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            {pendingSegmentsCount > 0 && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onTranscribeAllPending}
                disabled={isTranscribingBatch || isGenerating}
              >
                <RefreshCw size={15} /> Transcribe Pending ({pendingSegmentsCount})
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={onGenerateMom}
              disabled={isGenerating}
            >
              <Sparkles size={16} /> {isGenerating ? 'Drafting MOM...' : 'Draft Professional MOM'}
            </button>
          </div>
        </div>
      </section>

      {/* Upload Pre-Recorded Meeting Media */}
      <section className="card">
        <div
          className="dropzone"
          role="button"
          tabIndex={0}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const file = e.dataTransfer.files?.[0];
            if (file) onUploadMedia(file);
          }}
        >
          <Upload size={22} style={{ color: '#818cf8', marginBottom: '6px' }} />
          <div style={{ fontSize: '14px', fontWeight: 700 }}>
            Upload Meeting Audio or Video Recording
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>
            Supports .mp3, .wav, .m4a, .webm, .ogg, .mp4 — long multi-hour files are automatically
            sliced into safe chunks so API limits never fail.
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,video/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onUploadMedia(file);
              e.target.value = '';
            }}
          />
        </div>
      </section>

      {/* Recorded Audio Chunks Table */}
      {segments.length > 0 && (
        <section className="card">
          <div className="card-title">
            <span>Recorded Audio Segments ({segments.length})</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Chunk</th>
                  <th>Time Range</th>
                  <th>Size</th>
                  <th>Audio Level</th>
                  <th>Status</th>
                  <th>Playback</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {segments.map((seg) => {
                  const statusBadge =
                    seg.status === 'transcribed'
                      ? 'badge-emerald'
                      : seg.status === 'transcribing'
                        ? 'badge-indigo'
                        : seg.status === 'error'
                          ? 'badge-rose'
                          : seg.status === 'silent'
                            ? 'badge-amber'
                            : 'badge-slate';
                  return (
                    <tr key={seg.id}>
                      <td>#{seg.index + 1}</td>
                      <td>
                        <span className="ts-pill">
                          {formatTimeRange(seg.startOffsetSec, seg.endOffsetSec)}
                        </span>
                      </td>
                      <td>{formatBytes(seg.sizeBytes)}</td>
                      <td>{seg.rmsDb > -95 ? `${seg.rmsDb} dBFS` : 'Silent'}</td>
                      <td>
                        <span className={`badge ${statusBadge}`}>{seg.status}</span>
                        {seg.errorMessage && (
                          <div style={{ fontSize: '11px', color: '#fda4af', marginTop: '3px' }}>
                            {seg.errorMessage}
                          </div>
                        )}
                      </td>
                      <td>
                        <SegmentAudioPlayer blob={seg.blob} />
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={seg.status === 'transcribing' || isTranscribingBatch}
                            onClick={() => onTranscribeSegment(seg.id)}
                          >
                            <RefreshCw size={13} />{' '}
                            {seg.status === 'transcribed' ? 'Re-transcribe' : 'Transcribe'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            aria-label={`Download segment ${seg.index + 1}`}
                            onClick={() =>
                              triggerDownload(
                                seg.blob,
                                `segment_${seg.index + 1}.webm`,
                                seg.mimeType
                              )
                            }
                          >
                            <Download size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Transcript View / Raw Paste & Speaker Rename */}
      <section className="card">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            marginBottom: '14px'
          }}
        >
          <div className="card-title" style={{ margin: 0 }}>
            <span>Transcript Workspace</span>
          </div>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn btn-sm ${!editMode ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setEditMode(false)}
            >
              Timeline View ({effectiveLines.length})
            </button>
            <button
              type="button"
              className={`btn btn-sm ${editMode ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setEditMode(true)}
            >
              Paste / Edit Raw Transcript
            </button>
            {rawTextForEditor && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  triggerDownload(
                    rawTextForEditor,
                    `${session.title || 'meeting'}_transcript.txt`,
                    'text/plain'
                  )
                }
              >
                <Download size={13} /> Export .txt
              </button>
            )}
          </div>
        </div>

        {!editMode && effectiveLines.length > 0 && (
          <>
            <div
              style={{
                display: 'flex',
                gap: '10px',
                flexWrap: 'wrap',
                marginBottom: '12px',
                alignItems: 'center'
              }}
            >
              <div style={{ position: 'relative', flex: '1 1 240px' }}>
                <Search
                  size={14}
                  style={{
                    position: 'absolute',
                    left: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--text-muted)'
                  }}
                />
                <input
                  type="search"
                  className="input"
                  style={{ paddingLeft: '30px' }}
                  placeholder="Filter transcript keywords or speaker..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>

              {uniqueSpeakers.length > 0 && (
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <UserCheck size={15} color="#a5b4fc" />
                  <select
                    className="select"
                    style={{ width: 'auto' }}
                    value={effectiveSpeakerFrom}
                    onChange={(e) => setSpeakerFrom(e.target.value)}
                    aria-label="Speaker to rename"
                  >
                    {uniqueSpeakers.map((sp) => (
                      <option key={sp} value={sp}>
                        {sp}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    className="input"
                    style={{ width: '160px' }}
                    placeholder="Rename speaker to..."
                    value={speakerTo}
                    onChange={(e) => setSpeakerTo(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={applySpeakerRename}
                  >
                    Rename All
                  </button>
                </div>
              )}
            </div>

            <div className="transcript-feed">
              {filteredLines.map((line) => (
                <div key={line.id} className="transcript-line-card">
                  <span className="ts-pill">[{line.timestampLabel}]</span>
                  <span className="speaker-pill">{line.speaker}</span>
                  <span>{line.text}</span>
                </div>
              ))}
            </div>
          </>
        )}

        {(editMode || effectiveLines.length === 0) && (
          <div className="field">
            <label htmlFor="raw-transcript-editor">
              Paste or edit meeting transcript (supports `[HH:MM:SS] Speaker: message` or plain
              notes)
            </label>
            <textarea
              id="raw-transcript-editor"
              className="textarea"
              rows={14}
              value={rawTextForEditor}
              onChange={(e) => {
                const text = e.target.value;
                onUpdateRawTranscript(text);
                onUpdateTranscriptLines(normalizeTranscriptLines([], text));
              }}
              placeholder={`Example:\n[00:01:10] Priya: Welcome everyone. Let's review Q4 launch blockers.\n[00:04:30] Arjun: Agreed — we will deploy the database replica by Friday.`}
            />
          </div>
        )}
      </section>
    </div>
  );
}
