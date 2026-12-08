import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardCopy,
  Download,
  Edit3,
  Eye,
  FileCode2,
  FileText,
  Plus,
  Printer,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2
} from 'lucide-react';
import type {
  ActionPriority,
  ActionStatus,
  GenerationProgress,
  MeetingSession,
  MomActionItem,
  MomDocument,
  MomTemplateId
} from '../types/mom';
import { MOM_TEMPLATES } from '../services/momEngine';
import {
  copyRichMomToClipboard,
  exportSessionBackupJson,
  momToDocxBlob,
  momToMarkdown,
  momToStandaloneHtml,
  sanitizeFilename,
  triggerDownload
} from '../services/exportService';
import { createId } from '../utils/time';

interface MomPreviewPanelProps {
  session: MeetingSession;
  isGenerating: boolean;
  progress: GenerationProgress;
  onChangeTemplate: (template: MomTemplateId) => void;
  onGenerateMom: () => void;
  onUpdateMom: (updated: MomDocument) => void;
}

const NEXT_STATUS: Record<ActionStatus, ActionStatus> = {
  Pending: 'In Progress',
  'In Progress': 'Done',
  Done: 'Pending'
};

export function MomPreviewPanel({
  session,
  isGenerating,
  progress,
  onChangeTemplate,
  onGenerateMom,
  onUpdateMom
}: MomPreviewPanelProps) {
  const [editMode, setEditMode] = useState(false);
  const [viewMode, setViewMode] = useState<'both' | 'mom' | 'full_draft'>('both');
  const [includeFullDraftInExport, setIncludeFullDraftInExport] = useState(true);
  const [draftSearch, setDraftSearch] = useState('');
  const [copiedState, setCopiedState] = useState<'rich' | 'md' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const mom = session.mom;
  const baseFilename = sanitizeFilename(mom?.title || session.title);

  const handleCopyRich = async () => {
    if (!mom) return;
    setExportError(null);
    try {
      await copyRichMomToClipboard(mom, includeFullDraftInExport);
      setCopiedState('rich');
      setTimeout(() => setCopiedState(null), 2200);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Clipboard copy failed.');
    }
  };

  const handleCopyMarkdown = async () => {
    if (!mom) return;
    setExportError(null);
    try {
      await navigator.clipboard.writeText(momToMarkdown(mom, includeFullDraftInExport));
      setCopiedState('md');
      setTimeout(() => setCopiedState(null), 2200);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Clipboard copy failed.');
    }
  };

  const handleDownloadDocx = async () => {
    if (!mom) return;
    setExportError(null);
    try {
      const blob = await momToDocxBlob(mom, includeFullDraftInExport);
      triggerDownload(
        blob,
        `${baseFilename}_MOM.docx`,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Could not build DOCX document.');
    }
  };

  const toggleActionStatus = (actionId: string) => {
    if (!mom) return;
    onUpdateMom({
      ...mom,
      actionItems: mom.actionItems.map((a) =>
        a.id === actionId ? { ...a, status: NEXT_STATUS[a.status] } : a
      )
    });
  };

  const updateActionItem = (actionId: string, patch: Partial<MomActionItem>) => {
    if (!mom) return;
    onUpdateMom({
      ...mom,
      actionItems: mom.actionItems.map((a) => (a.id === actionId ? { ...a, ...patch } : a))
    });
  };

  const addActionItem = () => {
    if (!mom) return;
    const newAction: MomActionItem = {
      id: createId('act'),
      task: 'New follow-up action item',
      owner: mom.attendees[0] || 'Unassigned',
      dueDate: 'TBD',
      priority: 'Medium',
      status: 'Pending',
      context: '',
      timestamp: ''
    };
    onUpdateMom({
      ...mom,
      actionItems: [...mom.actionItems, newAction]
    });
  };

  const deleteActionItem = (actionId: string) => {
    if (!mom) return;
    onUpdateMom({
      ...mom,
      actionItems: mom.actionItems.filter((a) => a.id !== actionId)
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Progress Banner */}
      {isGenerating && (
        <div className="alert alert-info no-print" role="status">
          <div style={{ width: '100%' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
              <strong>{progress.message || 'Drafting Minutes of Meeting...'}</strong>
              <span>
                {progress.total > 0 ? `${progress.current}/${progress.total}` : ''}
              </span>
            </div>
            <div className="meter-track">
              <div
                className="meter-fill meeting"
                style={{
                  width: `${
                    progress.total > 0
                      ? Math.min(100, Math.round((progress.current / progress.total) * 100))
                      : 35
                  }%`
                }}
              />
            </div>
          </div>
        </div>
      )}

      {exportError && (
        <div className="alert alert-danger no-print" role="alert">
          <span>{exportError}</span>
        </div>
      )}

      {/* Top Controls & Export Toolbar */}
      <div className="card mom-toolbar no-print">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <select
            className="select"
            style={{ width: 'auto' }}
            aria-label="MOM template"
            value={session.template}
            onChange={(e) => onChangeTemplate(e.target.value as MomTemplateId)}
          >
            {(Object.keys(MOM_TEMPLATES) as MomTemplateId[]).map((tpl) => (
              <option key={tpl} value={tpl}>
                {MOM_TEMPLATES[tpl].label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="btn btn-primary"
            onClick={onGenerateMom}
            disabled={isGenerating}
          >
            <RefreshCw size={15} /> {mom ? 'Regenerate MOM' : 'Draft MOM Now'}
          </button>

          {mom && (
            <button
              type="button"
              className={`btn ${editMode ? 'btn-warning' : 'btn-secondary'}`}
              onClick={() => setEditMode((v) => !v)}
            >
              {editMode ? <Eye size={15} /> : <Edit3 size={15} />}
              {editMode ? 'Done Editing' : 'Edit MOM'}
            </button>
          )}
        </div>

        {mom && (
          <div className="mom-export-group">
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopyRich}>
              {copiedState === 'rich' ? <Check size={14} /> : <ClipboardCopy size={14} />}
              {copiedState === 'rich' ? 'Copied Rich MOM!' : 'Copy Rich Text'}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopyMarkdown}>
              {copiedState === 'md' ? <Check size={14} /> : <FileText size={14} />}
              {copiedState === 'md' ? 'Copied MD!' : 'Copy Markdown'}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadDocx}>
              <Download size={14} /> Word (.docx)
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => window.print()}
            >
              <Printer size={14} /> Print / PDF
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                triggerDownload(
                  momToStandaloneHtml(mom, includeFullDraftInExport),
                  `${baseFilename}_MOM.html`,
                  'text/html'
                )
              }
            >
              <FileCode2 size={14} /> .html
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                triggerDownload(
                  momToMarkdown(mom, includeFullDraftInExport),
                  `${baseFilename}_MOM.md`,
                  'text/markdown'
                )
              }
            >
              .md
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                triggerDownload(
                  exportSessionBackupJson(session),
                  `${baseFilename}_backup.json`,
                  'application/json'
                )
              }
            >
              Backup .json
            </button>
          </div>
        )}

        {mom && (
          <div
            style={{
              width: '100%',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
              paddingTop: '10px',
              borderTop: '1px solid var(--border-subtle)'
            }}
          >
            <div className="nav-tabs" role="tablist" aria-label="MOM View Mode">
              <button
                type="button"
                className={`nav-tab ${viewMode === 'both' ? 'active' : ''}`}
                onClick={() => setViewMode('both')}
              >
                MOM + Full Draft
              </button>
              <button
                type="button"
                className={`nav-tab ${viewMode === 'mom' ? 'active' : ''}`}
                onClick={() => setViewMode('mom')}
              >
                Executive MOM Only
              </button>
              <button
                type="button"
                className={`nav-tab ${viewMode === 'full_draft' ? 'active' : ''}`}
                onClick={() => setViewMode('full_draft')}
              >
                Full Complete Draft ({mom.fullDraft?.totalWords ?? mom.coverage.totalWords} words)
              </button>
            </div>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '12px',
                color: 'var(--text-secondary)'
              }}
            >
              <input
                type="checkbox"
                checked={includeFullDraftInExport}
                onChange={(e) => setIncludeFullDraftInExport(e.target.checked)}
              />
              Include Complete Full Draft Appendix in Exports
            </label>
          </div>
        )}
      </div>

      {/* Empty State */}
      {!mom && !isGenerating && (
        <div className="card" style={{ textAlign: 'center', padding: '48px 24px' }}>
          <Sparkles size={32} color="#818cf8" style={{ marginBottom: '12px' }} />
          <h2 style={{ margin: '0 0 8px', fontSize: '20px' }}>Ready to Draft Your MOM</h2>
          <p style={{ margin: '0 auto 20px', maxWidth: '540px', color: 'var(--text-muted)', fontSize: '14px' }}>
            Record a meeting from Capture &amp; Listen, upload an audio/video file, or paste your
            transcript — then click below to synthesize an executive Minutes of Meeting covering
            every point.
          </p>
          <button type="button" className="btn btn-primary btn-lg" onClick={onGenerateMom}>
            <Sparkles size={17} /> Generate Minutes of Meeting
          </button>
        </div>
      )}

      {/* Professional Executive MOM Sheet */}
      {mom && (
        <article className="mom-sheet" aria-label="Minutes of Meeting Document">
          {/* Hero Header */}
          <header className="mom-hero">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '8px'
              }}
            >
              <span className="mom-kicker">
                Minutes of Meeting • {MOM_TEMPLATES[mom.template]?.label || mom.template}
              </span>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  fontSize: '11px',
                  background: 'rgba(16, 185, 129, 0.2)',
                  color: '#a7f3d0',
                  padding: '3px 10px',
                  borderRadius: '999px',
                  fontWeight: 600
                }}
              >
                <ShieldCheck size={13} />
                {mom.coverage.completenessPct}% Full Coverage ({mom.coverage.coveredSegments}/
                {mom.coverage.totalSegments} segments • {mom.coverage.totalWords} words)
              </span>
            </div>

            {editMode ? (
              <input
                type="text"
                className="input"
                style={{
                  marginTop: '8px',
                  marginBottom: '12px',
                  fontSize: '20px',
                  fontWeight: 700
                }}
                value={mom.title}
                onChange={(e) => onUpdateMom({ ...mom, title: e.target.value })}
                aria-label="Edit MOM title"
              />
            ) : (
              <h2 className="mom-doc-title">{mom.title}</h2>
            )}

            <div className="mom-meta-grid">
              <div>
                <span className="mom-meta-label">Date &amp; Time</span>
                {mom.dateLabel} at {mom.timeLabel}
              </div>
              <div>
                <span className="mom-meta-label">Duration &amp; Platform</span>
                {mom.durationLabel} • {mom.platform}
              </div>
              <div>
                <span className="mom-meta-label">Generated By</span>
                {mom.providerUsed} ({mom.modelUsed})
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <span className="mom-meta-label">Attendees</span>
                {mom.attendees.length > 0 ? mom.attendees.join(', ') : 'Not specified'}
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <span className="mom-meta-label">Agenda</span>
                {mom.agenda}
              </div>
            </div>
          </header>

          {/* Executive Summary */}
          {viewMode !== 'full_draft' && (
            <>
              <section className="mom-section">
                <h3 className="mom-section-title">Executive Summary</h3>
            {editMode ? (
              <textarea
                className="textarea"
                style={{ background: '#f8fafc', color: '#0f172a', borderColor: '#cbd5e1' }}
                rows={4}
                value={mom.executiveSummary}
                onChange={(e) => onUpdateMom({ ...mom, executiveSummary: e.target.value })}
                aria-label="Edit executive summary"
              />
            ) : (
              <div className="mom-summary-box">{mom.executiveSummary}</div>
            )}
          </section>

          {/* Key Takeaways */}
          {mom.keyTakeaways.length > 0 && (
            <section className="mom-section">
              <h3 className="mom-section-title">Key Takeaways</h3>
              <ul className="mom-points">
                {mom.keyTakeaways.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </section>
          )}

          {/* Detailed Discussion Breakdown */}
          <section className="mom-section">
            <h3 className="mom-section-title">
              <span>Detailed Discussion Breakdown ({mom.topics.length} Sections)</span>
            </h3>
            {mom.topics.length === 0 ? (
              <p style={{ color: '#475569', fontSize: '13.5px' }}>No detailed topics captured.</p>
            ) : (
              mom.topics.map((topic, idx) => (
                <div key={topic.id} className="mom-topic-card">
                  <div className="mom-topic-header">
                    <span className="mom-topic-title">
                      {idx + 1}. {topic.title}
                    </span>
                    <span className="mom-time-chip">{topic.timeRange}</span>
                  </div>
                  {topic.speakers.length > 0 && (
                    <div style={{ fontSize: '12px', color: '#475569', marginTop: '4px' }}>
                      Contributors: {topic.speakers.join(', ')}
                    </div>
                  )}
                  {topic.summary && (
                    <p style={{ margin: '8px 0 4px', fontSize: '13.5px', color: '#334155' }}>
                      {topic.summary}
                    </p>
                  )}
                  {topic.detailedPoints.length > 0 && (
                    <ul className="mom-points">
                      {topic.detailedPoints.map((pt, pIdx) => (
                        <li key={pIdx}>{pt}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))
            )}
          </section>

          {/* Key Decisions */}
          {mom.decisions.length > 0 && (
            <section className="mom-section">
              <h3 className="mom-section-title">Key Decisions ({mom.decisions.length})</h3>
              <table className="mom-sheet-table">
                <thead>
                  <tr>
                    <th>Decision</th>
                    <th>Rationale / Context</th>
                    <th>Owner / Approver</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {mom.decisions.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <strong>{d.decision}</strong>
                      </td>
                      <td>{d.rationale || '—'}</td>
                      <td>{d.owner || 'Team'}</td>
                      <td>{d.timestamp || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {/* Action Items Matrix */}
          <section className="mom-section">
            <h3 className="mom-section-title">
              <span>Action Items &amp; Next Steps ({mom.actionItems.length})</span>
              {editMode && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm no-print"
                  onClick={addActionItem}
                >
                  <Plus size={14} /> Add Action Item
                </button>
              )}
            </h3>

            {mom.actionItems.length === 0 ? (
              <p style={{ color: '#475569', fontSize: '13.5px' }}>
                No explicit action items identified.
              </p>
            ) : (
              <table className="mom-sheet-table">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Action / Deliverable</th>
                    <th>Owner</th>
                    <th>Due Date</th>
                    <th>Priority</th>
                    {editMode && <th className="no-print">Remove</th>}
                  </tr>
                </thead>
                <tbody>
                  {mom.actionItems.map((act) => {
                    const pillClass =
                      act.priority === 'High'
                        ? 'pill-high'
                        : act.priority === 'Low'
                          ? 'pill-low'
                          : 'pill-medium';
                    return (
                      <tr key={act.id}>
                        <td>
                          <button
                            type="button"
                            onClick={() => toggleActionStatus(act.id)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '5px',
                              border: '1px solid #cbd5e1',
                              background: act.status === 'Done' ? '#dcfce7' : '#ffffff',
                              color: act.status === 'Done' ? '#166534' : '#334155',
                              borderRadius: '6px',
                              padding: '4px 8px',
                              fontSize: '12px',
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                            title="Click to cycle status"
                          >
                            <CheckCircle2 size={13} />
                            {act.status}
                          </button>
                        </td>
                        <td>
                          {editMode ? (
                            <input
                              type="text"
                              className="input"
                              style={{
                                background: '#ffffff',
                                color: '#0f172a',
                                borderColor: '#cbd5e1'
                              }}
                              value={act.task}
                              onChange={(e) =>
                                updateActionItem(act.id, { task: e.target.value })
                              }
                            />
                          ) : (
                            <>
                              <strong>{act.task}</strong>
                              {act.context && (
                                <div style={{ fontSize: '12px', color: '#475569', marginTop: '2px' }}>
                                  {act.context}
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td>
                          {editMode ? (
                            <input
                              type="text"
                              className="input"
                              style={{
                                background: '#ffffff',
                                color: '#0f172a',
                                borderColor: '#cbd5e1'
                              }}
                              value={act.owner}
                              onChange={(e) =>
                                updateActionItem(act.id, { owner: e.target.value })
                              }
                            />
                          ) : (
                            act.owner
                          )}
                        </td>
                        <td>
                          {editMode ? (
                            <input
                              type="text"
                              className="input"
                              style={{
                                background: '#ffffff',
                                color: '#0f172a',
                                borderColor: '#cbd5e1'
                              }}
                              value={act.dueDate}
                              onChange={(e) =>
                                updateActionItem(act.id, { dueDate: e.target.value })
                              }
                            />
                          ) : (
                            act.dueDate
                          )}
                        </td>
                        <td>
                          {editMode ? (
                            <select
                              className="select"
                              style={{
                                background: '#ffffff',
                                color: '#0f172a',
                                borderColor: '#cbd5e1'
                              }}
                              value={act.priority}
                              onChange={(e) =>
                                updateActionItem(act.id, {
                                  priority: e.target.value as ActionPriority
                                })
                              }
                            >
                              <option value="High">High</option>
                              <option value="Medium">Medium</option>
                              <option value="Low">Low</option>
                            </select>
                          ) : (
                            <span className={`pill-light ${pillClass}`}>{act.priority}</span>
                          )}
                        </td>
                        {editMode && (
                          <td className="no-print">
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              aria-label="Delete action item"
                              onClick={() => deleteActionItem(act.id)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>

          {/* Risks & Blockers */}
          {mom.risksAndBlockers.length > 0 && (
            <section className="mom-section">
              <h3 className="mom-section-title">
                Risks, Blockers &amp; Escalations ({mom.risksAndBlockers.length})
              </h3>
              <table className="mom-sheet-table">
                <thead>
                  <tr>
                    <th>Risk / Blocker</th>
                    <th>Impact</th>
                    <th>Mitigation</th>
                    <th>Owner</th>
                  </tr>
                </thead>
                <tbody>
                  {mom.risksAndBlockers.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <strong>{r.issue}</strong>
                      </td>
                      <td>{r.impact || '—'}</td>
                      <td>{r.mitigation || '—'}</td>
                      <td>{r.owner || 'Team'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {/* Open Questions */}
          {mom.openQuestions.length > 0 && (
            <section className="mom-section">
              <h3 className="mom-section-title">
                Open Questions &amp; Parking Lot ({mom.openQuestions.length})
              </h3>
              <ul className="mom-points">
                {mom.openQuestions.map((q) => (
                  <li key={q.id}>
                    <strong>{q.question}</strong>{' '}
                    <span style={{ color: '#475569' }}>
                      ({q.raisedBy}
                      {q.timestamp ? ` at ${q.timestamp}` : ''}
                      {q.context ? ` — ${q.context}` : ''})
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Next Steps */}
          {mom.nextMeetingNotes && (
            <section className="mom-section">
              <h3 className="mom-section-title">Next Meeting &amp; Follow-Up Notes</h3>
              <div className="mom-summary-box" style={{ whiteSpace: 'pre-wrap' }}>
                {mom.nextMeetingNotes}
              </div>
            </section>
          )}
            </>
          )}

          {/* Stage 1: Complete Full Meeting Draft (Every Spoken Word, Bookmark & Note) */}
          {viewMode !== 'mom' && mom.fullDraft && (
            <section className="mom-section" aria-label="Complete Full Draft">
              <h3 className="mom-section-title">
                <span>
                  Stage 1 Complete Full Draft ({mom.fullDraft.totalEntries} entries •{' '}
                  {mom.fullDraft.totalWords} words)
                </span>
                <input
                  type="search"
                  className="input no-print"
                  style={{
                    width: '240px',
                    background: '#f8fafc',
                    color: '#0f172a',
                    borderColor: '#cbd5e1',
                    padding: '5px 10px',
                    fontSize: '12px'
                  }}
                  placeholder="Search every word in draft..."
                  value={draftSearch}
                  onChange={(e) => setDraftSearch(e.target.value)}
                />
              </h3>
              <p style={{ fontSize: '12.5px', color: '#475569', marginTop: 0 }}>
                {mom.fullDraft.summaryNote}
              </p>
              {mom.fullDraft.entries.length === 0 ? (
                <p style={{ color: '#475569', fontSize: '13.5px' }}>
                  No spoken words or notes captured yet.
                </p>
              ) : (
                <div
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: '10px',
                    padding: '14px 16px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px'
                  }}
                >
                  {mom.fullDraft.entries
                    .filter((entry) => {
                      const q = draftSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        entry.content.toLowerCase().includes(q) ||
                        entry.speaker.toLowerCase().includes(q)
                      );
                    })
                    .map((entry) => (
                      <div
                        key={entry.id}
                        style={{
                          fontSize: '13px',
                          lineHeight: 1.55,
                          color: '#0f172a',
                          borderBottom: '1px solid #e2e8f0',
                          paddingBottom: '5px'
                        }}
                      >
                        <span
                          style={{
                            fontFamily: "'JetBrains Mono', monospace",
                            fontSize: '11.5px',
                            color: '#4338ca',
                            fontWeight: 600
                          }}
                        >
                          [{entry.timestamp}]
                        </span>{' '}
                        <strong style={{ color: '#1e1b4b' }}>{entry.speaker}:</strong>{' '}
                        <span>{entry.content}</span>
                      </div>
                    ))}
                </div>
              )}
            </section>
          )}
        </article>
      )}
    </div>
  );
}
