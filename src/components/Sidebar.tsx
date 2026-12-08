import { useRef, useState } from 'react';
import {
  FileText,
  FolderUp,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2
} from 'lucide-react';
import type { MeetingSession, ProviderSettings } from '../types/mom';
import { formatHumanDuration } from '../utils/time';
import { hasRequiredApiKey, resolveEffectiveProviders } from '../services/providers';

interface SidebarProps {
  meetings: MeetingSession[];
  activeMeetingId: string;
  settings: ProviderSettings;
  isRecording: boolean;
  onSelectMeeting: (id: string) => void;
  onNewMeeting: () => void;
  onLoadDemo: () => void;
  onImportBackup: (file: File) => void;
  onDeleteMeeting: (id: string) => void;
  onOpenSettings: () => void;
}

export function Sidebar({
  meetings,
  activeMeetingId,
  settings,
  isRecording,
  onSelectMeeting,
  onNewMeeting,
  onLoadDemo,
  onImportBackup,
  onDeleteMeeting,
  onOpenSettings
}: SidebarProps) {
  const [query, setQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filtered = meetings.filter((m) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      m.title.toLowerCase().includes(q) ||
      m.platform.toLowerCase().includes(q) ||
      m.attendeesText.toLowerCase().includes(q)
    );
  });

  const { sttProvider, llmProvider } = resolveEffectiveProviders(settings);
  const aiReady =
    llmProvider !== 'offline' &&
    llmProvider !== 'local-whisper' &&
    hasRequiredApiKey(settings, llmProvider);
  const localWhisperActive = sttProvider === 'local-whisper';

  return (
    <aside className="sidebar no-print">
      <div className="sidebar-brand">
        <div className="brand-row">
          <div className="brand-icon" aria-hidden="true">
            <FileText size={18} />
          </div>
          <div>
            <h1 className="brand-title">MOM Maker</h1>
            <p className="brand-sub">Ultimate Meeting Minutes Studio</p>
          </div>
        </div>
      </div>

      <div className="sidebar-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={onNewMeeting}
          disabled={isRecording}
        >
          <Plus size={16} /> New Meeting
        </button>

        <div className="sidebar-secondary-row">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onLoadDemo}
            disabled={isRecording}
            title="Load a realistic 2h+ meeting sample to test MOM drafting immediately"
          >
            <Sparkles size={14} /> Try Demo
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={isRecording}
          >
            <FolderUp size={14} /> Import JSON
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportBackup(file);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <div className="sidebar-search">
        <div style={{ position: 'relative' }}>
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
            style={{ paddingLeft: '30px', fontSize: '12px' }}
            placeholder="Search saved meetings..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search saved meetings"
          />
        </div>
      </div>

      <div className="sidebar-list" aria-label="Saved meetings">
        {filtered.length === 0 ? (
          <div style={{ padding: '16px', fontSize: '12px', color: 'var(--text-muted)' }}>
            No matching meetings yet.
          </div>
        ) : (
          filtered.map((m) => {
            const isActive = m.id === activeMeetingId;
            const statusClass =
              m.status === 'recording'
                ? 'badge-rose'
                : m.status === 'completed' || m.mom
                  ? 'badge-emerald'
                  : m.status === 'interrupted' || m.status === 'paused'
                    ? 'badge-amber'
                    : 'badge-slate';
            const statusText = m.mom ? 'MOM Ready' : m.status;

            return (
              <div
                key={m.id}
                className={`meeting-item ${isActive ? 'active' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => {
                  if (!isRecording || isActive) onSelectMeeting(m.id);
                }}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && (!isRecording || isActive)) {
                    e.preventDefault();
                    onSelectMeeting(m.id);
                  }
                }}
              >
                <div className="meeting-item-header">
                  <span className="meeting-item-title">{m.title || 'Untitled Meeting'}</span>
                  {meetings.length > 1 && !isRecording && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ padding: '2px 5px' }}
                      aria-label={`Delete ${m.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (confirmDeleteId === m.id) {
                          setConfirmDeleteId(null);
                          onDeleteMeeting(m.id);
                        } else {
                          setConfirmDeleteId(m.id);
                        }
                      }}
                    >
                      <Trash2
                        size={13}
                        color={confirmDeleteId === m.id ? '#fb7185' : undefined}
                      />
                    </button>
                  )}
                </div>

                {confirmDeleteId === m.id && (
                  <div
                    style={{
                      fontSize: '11px',
                      color: '#fda4af',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center'
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span>Click trash again to delete</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ padding: '1px 6px', fontSize: '11px' }}
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                )}

                <div className="meeting-item-meta">
                  <span className={`badge ${statusClass}`}>{statusText}</span>
                  <span>{m.platform}</span>
                  {m.durationSec > 0 && <span>• {formatHumanDuration(m.durationSec)}</span>}
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="sidebar-footer">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px'
          }}
        >
          <div>
            <div style={{ fontSize: '12px', fontWeight: 600 }}>
              {aiReady
                ? `${llmProvider.toUpperCase()} Connected`
                : localWhisperActive
                  ? 'Local Whisper AI (Free)'
                  : 'Offline Heuristic Mode'}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
              {aiReady
                ? `${sttProvider === 'local-whisper' ? 'Local Whisper STT' : 'Cloud STT'} + Map-Reduce MOM`
                : localWhisperActive
                  ? 'Full mixed audio STT + Full Draft'
                  : 'Transcript paste + local MOM'}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onOpenSettings}
            aria-label="Open settings"
          >
            <Settings size={14} /> Settings
          </button>
        </div>
      </div>
    </aside>
  );
}
