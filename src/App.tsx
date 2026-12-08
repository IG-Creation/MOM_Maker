import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileAudio, FileText, Mic, Settings } from 'lucide-react';
import type {
  AudioSegmentRecord,
  BookmarkCategory,
  CaptureDiagnostics,
  GenerationProgress,
  MeetingSession,
  MomDocument,
  MomTemplateId,
  ProviderSettings
} from './types/mom';
import {
  createEmptyMeeting,
  deleteMeeting,
  findInterruptedMeetings,
  getSegmentsForMeeting,
  listMeetings,
  loadSettings,
  parseImportedSessionJson,
  saveMeeting,
  saveSegment,
  saveSettings,
  updateSegment
} from './storage/db';
import {
  hasRequiredApiKey,
  mergeTranscriptLinesWithOverlap,
  resolveEffectiveProviders,
  transcribeAudioSegment
} from './services/providers';
import { generateMomDocument } from './services/momEngine';
import {
  MeetingCaptureEngine,
  MissingMeetingAudioError
} from './services/capture';
import { createSampleMultiHourMeeting } from './services/sampleData';
import { splitUploadedMediaFile } from './utils/audio';
import { createId, formatDuration } from './utils/time';
import { Sidebar } from './components/Sidebar';
import { RecoveryBanner } from './components/RecoveryBanner';
import { CapturePanel } from './components/CapturePanel';
import { TranscriptPanel } from './components/TranscriptPanel';
import { MomPreviewPanel } from './components/MomPreviewPanel';
import { SettingsModal } from './components/SettingsModal';

type WorkspaceTab = 'capture' | 'transcript' | 'mom';

const EMPTY_DIAGNOSTICS: CaptureDiagnostics = {
  hasMeetingAudio: false,
  hasMicAudio: false,
  meetingLevel: 0,
  micLevel: 0,
  mixedLevel: 0,
  silenceWarning: false,
  micMuted: false,
  sourceLabel: ''
};

const IDLE_PROGRESS: GenerationProgress = {
  phase: 'idle',
  message: '',
  current: 0,
  total: 0
};

export function App() {
  const [settings, setSettings] = useState<ProviderSettings>(() => loadSettings());
  const [meetings, setMeetings] = useState<MeetingSession[]>(() => [
    createEmptyMeeting({ template: loadSettings().defaultTemplate })
  ]);
  const [activeMeetingId, setActiveMeetingId] = useState<string>(() => meetings[0]?.id ?? '');
  const [segments, setSegments] = useState<AudioSegmentRecord[]>([]);
  const [interruptedSessions, setInterruptedSessions] = useState<MeetingSession[]>([]);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('capture');
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isTranscribingBatch, setIsTranscribingBatch] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [progress, setProgress] = useState<GenerationProgress>(IDLE_PROGRESS);
  const [diagnostics, setDiagnostics] = useState<CaptureDiagnostics>(EMPTY_DIAGNOSTICS);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [isMissingAudioError, setIsMissingAudioError] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [liveInterimText, setLiveInterimText] = useState<string>('');

  const captureEngineRef = useRef<MeetingCaptureEngine | null>(null);
  const meetingsRef = useRef<MeetingSession[]>(meetings);
  const segmentsRef = useRef<AudioSegmentRecord[]>(segments);
  const settingsRef = useRef<ProviderSettings>(settings);
  const userMutatedRef = useRef<boolean>(false);
  const transcribeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const lastTailTextRef = useRef<string>('');

  meetingsRef.current = meetings;
  segmentsRef.current = segments;
  settingsRef.current = settings;

  const activeMeeting = useMemo(() => {
    return (
      meetings.find((m) => m.id === activeMeetingId) ??
      meetings[0] ??
      createEmptyMeeting({ template: settings.defaultTemplate })
    );
  }, [meetings, activeMeetingId, settings.defaultTemplate]);

  // Initial load from IndexedDB
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const stored = await listMeetings();
        const interrupted = await findInterruptedMeetings();
        if (!mounted) return;

        if (stored.length > 0) {
          if (userMutatedRef.current) {
            setMeetings((prev) => {
              const existingIds = new Set(prev.map((m) => m.id));
              const merged = [...prev, ...stored.filter((m) => !existingIds.has(m.id))];
              meetingsRef.current = merged;
              return merged;
            });
          } else {
            meetingsRef.current = stored;
            setMeetings(stored);
            setActiveMeetingId(stored[0].id);
            const firstSegs = await getSegmentsForMeeting(stored[0].id);
            if (mounted) setSegments(firstSegs);
          }
        } else if (!userMutatedRef.current) {
          const initial =
            meetingsRef.current[0] ??
            createEmptyMeeting({ template: settingsRef.current.defaultTemplate });
          await saveMeeting(initial);
          if (mounted && !userMutatedRef.current) {
            meetingsRef.current = [initial];
            setMeetings([initial]);
            setActiveMeetingId(initial.id);
          }
        }
        if (mounted) setInterruptedSessions(interrupted);
      } catch {
        if (mounted && !activeMeetingId && meetingsRef.current[0]) {
          setActiveMeetingId(meetingsRef.current[0].id);
        }
      }
    })();

    return () => {
      mounted = false;
      void captureEngineRef.current?.stop();
    };
  }, []);

  // Warn before accidentally closing tab during active recording
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (isRecording || isPaused) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isRecording, isPaused]);

  const upsertAndPersistMeeting = useCallback(
    (meetingId: string, updater: (prev: MeetingSession) => MeetingSession) => {
      userMutatedRef.current = true;
      const current = meetingsRef.current.find((m) => m.id === meetingId);
      if (!current) return null;

      const updatedCopy: MeetingSession = {
        ...updater(current),
        updatedAt: new Date().toISOString()
      };

      meetingsRef.current = meetingsRef.current.map((item) =>
        item.id === meetingId ? updatedCopy : item
      );
      setMeetings((prevList) =>
        prevList.map((item) => (item.id === meetingId ? updatedCopy : item))
      );
      void saveMeeting(updatedCopy).catch(() => {});
      return updatedCopy;
    },
    []
  );

  const handleSelectMeeting = async (meetingId: string) => {
    userMutatedRef.current = true;
    setActiveMeetingId(meetingId);
    setCaptureError(null);
    setStatusNotice(null);
    try {
      const segs = await getSegmentsForMeeting(meetingId);
      setSegments(segs);
    } catch {
      setSegments([]);
    }
  };

  const handleNewMeeting = async () => {
    userMutatedRef.current = true;
    const created = createEmptyMeeting({ template: settings.defaultTemplate });
    meetingsRef.current = [created, ...meetingsRef.current];
    setMeetings((prev) => [created, ...prev]);
    setActiveMeetingId(created.id);
    setSegments([]);
    setActiveTab('capture');
    setCaptureError(null);
    setStatusNotice(null);
    await saveMeeting(created).catch(() => {});
  };

  const handleLoadDemo = async () => {
    userMutatedRef.current = true;
    const demo = createSampleMultiHourMeeting();
    meetingsRef.current = [demo, ...meetingsRef.current];
    setMeetings((prev) => [demo, ...prev]);
    setActiveMeetingId(demo.id);
    setSegments([]);
    setStatusNotice('Loaded sample 2h 25m meeting. Drafting comprehensive MOM...');
    await saveMeeting(demo).catch(() => {});
    setActiveTab('mom');
    await runMomGeneration(demo, 0);
  };

  const handleImportBackup = async (file: File) => {
    try {
      userMutatedRef.current = true;
      const text = await file.text();
      const imported = parseImportedSessionJson(text);
      meetingsRef.current = [imported, ...meetingsRef.current];
      setMeetings((prev) => [imported, ...prev]);
      setActiveMeetingId(imported.id);
      setSegments([]);
      await saveMeeting(imported).catch(() => {});
      setActiveTab(imported.mom ? 'mom' : 'transcript');
      setStatusNotice(`Imported backup "${imported.title}" successfully.`);
    } catch (err) {
      setCaptureError(err instanceof Error ? err.message : 'Failed to import JSON backup.');
      setIsMissingAudioError(false);
    }
  };

  const handleDeleteMeeting = async (meetingId: string) => {
    await deleteMeeting(meetingId).catch(() => {});
    setInterruptedSessions((prev) => prev.filter((m) => m.id !== meetingId));
    setMeetings((prev) => {
      const remaining = prev.filter((m) => m.id !== meetingId);
      if (remaining.length === 0) {
        const fresh = createEmptyMeeting({ template: settings.defaultTemplate });
        void saveMeeting(fresh).catch(() => {});
        setActiveMeetingId(fresh.id);
        setSegments([]);
        return [fresh];
      }
      if (activeMeetingId === meetingId) {
        setActiveMeetingId(remaining[0].id);
        void getSegmentsForMeeting(remaining[0].id)
          .then(setSegments)
          .catch(() => setSegments([]));
      }
      return remaining;
    });
  };

  const transcribeOneSegment = useCallback(
    async (
      meetingId: string,
      seg: AudioSegmentRecord,
      attendeesHint: string
    ): Promise<AudioSegmentRecord> => {
      const currentSettings = settingsRef.current;
      const { sttProvider } = resolveEffectiveProviders(currentSettings);

      if (
        currentSettings.skipSilentSegments &&
        seg.durationSec >= 10 &&
        seg.rmsDb < -62 &&
        seg.peak < 0.004
      ) {
        const updated =
          (await updateSegment(seg.id, { status: 'silent', errorMessage: undefined }).catch(
            () => undefined
          )) ?? { ...seg, status: 'silent' as const };
        setSegments((prev) => prev.map((s) => (s.id === seg.id ? updated : s)));
        return updated;
      }

      if (sttProvider === 'offline' || !hasRequiredApiKey(currentSettings, sttProvider)) {
        return seg;
      }

      setSegments((prev) =>
        prev.map((s) =>
          s.id === seg.id ? { ...s, status: 'transcribing', errorMessage: undefined } : s
        )
      );
      await updateSegment(seg.id, { status: 'transcribing', errorMessage: undefined }).catch(
        () => {}
      );

      try {
        const result = await transcribeAudioSegment(seg, currentSettings, {
          previousTailText: lastTailTextRef.current,
          attendeesHint,
          onLocalModelProgress: (ev) => {
            if (ev.status === 'progress' && typeof ev.progress === 'number') {
              setStatusNotice(
                `Loading Local Whisper AI model (${ev.progress}%) — cached in browser after first run...`
              );
            } else if (ev.status === 'ready') {
              setStatusNotice('Local Whisper AI ready — transcribing full mixed meeting audio...');
            }
          }
        });
        if (result.transcriptText) {
          lastTailTextRef.current = result.transcriptText.slice(-300);
        }

        const updated: AudioSegmentRecord = {
          ...seg,
          status: 'transcribed',
          errorMessage: undefined,
          transcriptText: result.transcriptText,
          lines: result.lines
        };
        await updateSegment(seg.id, {
          status: 'transcribed',
          errorMessage: undefined,
          transcriptText: result.transcriptText,
          lines: result.lines
        }).catch(() => {});

        setSegments((prev) => {
          const nextSegs = prev.map((s) => (s.id === seg.id ? updated : s));
          const authoritativeLines = mergeTranscriptLinesWithOverlap(
            nextSegs.flatMap((item) => item.lines ?? [])
          );
          const maxTranscribedEndSec = nextSegs
            .filter((s) => s.status === 'transcribed')
            .reduce((max, s) => Math.max(max, s.endOffsetSec), 0);

          upsertAndPersistMeeting(meetingId, (m) => {
            // Keep live interim captions only for time AFTER the latest transcribed audio chunk
            const remainingInterim = m.transcriptLines.filter(
              (l) => l.isInterim && l.timestampSec > maxTranscribedEndSec
            );
            const combined = mergeTranscriptLinesWithOverlap([
              ...authoritativeLines,
              ...remainingInterim
            ]);
            return {
              ...m,
              transcriptLines: combined,
              rawTranscriptText: combined
                .map((l) => `[${l.timestampLabel}] ${l.speaker}: ${l.text}`)
                .join('\n')
            };
          });
          return nextSegs;
        });

        return updated;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const errored: AudioSegmentRecord = {
          ...seg,
          status: 'error',
          errorMessage: msg
        };
        await updateSegment(seg.id, { status: 'error', errorMessage: msg }).catch(() => {});
        setSegments((prev) => prev.map((s) => (s.id === seg.id ? errored : s)));
        return errored;
      }
    },
    [upsertAndPersistMeeting]
  );

  const enqueueSegmentPipeline = useCallback(
    (meetingId: string, seg: AudioSegmentRecord, attendeesHint: string) => {
      transcribeQueueRef.current = transcribeQueueRef.current
        .then(async () => {
          const currentSettings = settingsRef.current;
          const { sttProvider } = resolveEffectiveProviders(currentSettings);
          if (
            currentSettings.autoTranscribeLive &&
            sttProvider !== 'offline' &&
            hasRequiredApiKey(currentSettings, sttProvider)
          ) {
            await transcribeOneSegment(meetingId, seg, attendeesHint);
          }
        })
        .catch(() => {});
    },
    [transcribeOneSegment]
  );

  const startCaptureWithMode = async (overrideMode?: MeetingSession['captureMode']) => {
    const meeting = activeMeeting;
    const mode = overrideMode ?? meeting.captureMode;
    if (overrideMode) {
      upsertAndPersistMeeting(meeting.id, (m) => ({ ...m, captureMode: overrideMode }));
    }

    setCaptureError(null);
    setIsMissingAudioError(false);
    setStatusNotice(null);
    lastTailTextRef.current = '';

    const engine = new MeetingCaptureEngine({
      meetingId: meeting.id,
      mode,
      segmentIntervalSec: settings.segmentIntervalSec,
      initialElapsedSec: meeting.durationSec,
      initialSegmentIndex: segmentsRef.current.length,
      callbacks: {
        onDiagnostics: (diag) => setDiagnostics(diag),
        onTick: (elapsedSec) => {
          upsertAndPersistMeeting(meeting.id, (m) => ({
            ...m,
            durationSec: elapsedSec
          }));
        },
        onSegmentReady: (segment) => {
          setSegments((prev) => [...prev, segment]);
          void saveSegment(segment).catch(() => {});
          const latestMeeting = meetingsRef.current.find((m) => m.id === meeting.id);
          enqueueSegmentPipeline(
            meeting.id,
            segment,
            latestMeeting?.attendeesText || ''
          );
        },
        onLiveCaption: (line) => {
          setLiveInterimText('');
          upsertAndPersistMeeting(meeting.id, (m) => {
            const nextLines = [...m.transcriptLines, line];
            return {
              ...m,
              transcriptLines: nextLines,
              rawTranscriptText: nextLines
                .map((l) => `[${l.timestampLabel}] ${l.speaker}: ${l.text}`)
                .join('\n')
            };
          });
        },
        onInterimCaption: (text) => setLiveInterimText(text),
        onWarning: (msg) => setStatusNotice(msg),
        onExternalStop: (reason) => {
          setIsRecording(false);
          setIsPaused(false);
          setLiveInterimText('');
          setDiagnostics(EMPTY_DIAGNOSTICS);
          setStatusNotice(reason);
          upsertAndPersistMeeting(meeting.id, (m) => ({
            ...m,
            status: 'paused'
          }));
        }
      }
    });

    try {
      // Always enable instant live captions companion when mic is active;
      // authoritative chunk STT replaces interim approximations per 30s segment.
      await engine.start(true);
      captureEngineRef.current = engine;
      setIsRecording(true);
      setIsPaused(false);

      upsertAndPersistMeeting(meeting.id, (m) => ({
        ...m,
        status: 'recording',
        startedAt: m.startedAt || new Date().toISOString(),
        segmentIntervalSec: settings.segmentIntervalSec
      }));
    } catch (err) {
      if (err instanceof MissingMeetingAudioError) {
        setIsMissingAudioError(true);
        setCaptureError(err.message);
      } else {
        setIsMissingAudioError(false);
        setCaptureError(err instanceof Error ? err.message : String(err));
      }
      setIsRecording(false);
      setIsPaused(false);
    }
  };

  const handlePauseRecording = async () => {
    await captureEngineRef.current?.pause();
    setIsRecording(false);
    setIsPaused(true);
    upsertAndPersistMeeting(activeMeeting.id, (m) => ({ ...m, status: 'paused' }));
  };

  const handleResumeRecording = async () => {
    await captureEngineRef.current?.resume();
    setIsRecording(true);
    setIsPaused(false);
    upsertAndPersistMeeting(activeMeeting.id, (m) => ({ ...m, status: 'recording' }));
  };

  const handleToggleMicMute = () => {
    const next = !diagnostics.micMuted;
    captureEngineRef.current?.setMicMuted(next);
    setDiagnostics((d) => ({ ...d, micMuted: next }));
  };

  const handleAddBookmark = (category: BookmarkCategory, text: string) => {
    const sec = activeMeeting.durationSec;
    const bm = {
      id: createId('bm'),
      timestampSec: sec,
      timestampLabel: formatDuration(sec),
      category,
      text,
      createdAt: new Date().toISOString()
    };
    upsertAndPersistMeeting(activeMeeting.id, (m) => ({
      ...m,
      bookmarks: [...m.bookmarks, bm]
    }));
  };

  const transcribeAllPendingSegments = async (meeting: MeetingSession) => {
    const currentSettings = settingsRef.current;
    const { sttProvider } = resolveEffectiveProviders(currentSettings);
    if (sttProvider === 'offline' || !hasRequiredApiKey(currentSettings, sttProvider)) {
      return;
    }

    const currentSegs = await getSegmentsForMeeting(meeting.id).catch(
      () => segmentsRef.current
    );
    const pending = currentSegs.filter(
      (s) => s.status === 'recorded' || s.status === 'error'
    );
    if (pending.length === 0) return;

    setIsTranscribingBatch(true);
    setProgress({
      phase: 'transcribing',
      message: `Transcribing ${pending.length} pending audio segment(s)...`,
      current: 0,
      total: pending.length
    });

    for (let i = 0; i < pending.length; i++) {
      setProgress({
        phase: 'transcribing',
        message: `Transcribing segment ${i + 1} of ${pending.length}...`,
        current: i + 1,
        total: pending.length
      });
      await transcribeOneSegment(meeting.id, pending[i], meeting.attendeesText);
    }

    setIsTranscribingBatch(false);
  };

  const runMomGeneration = async (
    targetMeeting: MeetingSession,
    audioSegmentsCount?: number
  ) => {
    setIsGenerating(true);
    setCaptureError(null);
    setProgress({
      phase: 'mapping',
      message: 'Preparing transcript and segment coverage...',
      current: 0,
      total: 1
    });

    try {
      const latestMeeting =
        meetingsRef.current.find((m) => m.id === targetMeeting.id) ?? targetMeeting;
      const doc = await generateMomDocument(latestMeeting, settingsRef.current, {
        totalAudioSegments: audioSegmentsCount ?? segmentsRef.current.length,
        onProgress: setProgress
      });

      upsertAndPersistMeeting(latestMeeting.id, (m) => ({
        ...m,
        status: 'completed',
        endedAt: m.endedAt || new Date().toISOString(),
        mom: doc
      }));
      setActiveTab('mom');
      setStatusNotice(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setCaptureError(`MOM Generation failed: ${message}`);
      setIsMissingAudioError(false);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleStopAndDraftMom = async () => {
    if (captureEngineRef.current) {
      await captureEngineRef.current.stop();
      captureEngineRef.current = null;
    }
    setIsRecording(false);
    setIsPaused(false);
    setLiveInterimText('');
    setDiagnostics(EMPTY_DIAGNOSTICS);

    setActiveTab('mom');
    setIsGenerating(true);
    await transcribeQueueRef.current.catch(() => {});

    const latestMeeting =
      meetingsRef.current.find((m) => m.id === activeMeeting.id) ?? activeMeeting;

    await transcribeAllPendingSegments(latestMeeting);

    const refreshedSegments = await getSegmentsForMeeting(latestMeeting.id).catch(
      () => segmentsRef.current
    );
    const refreshedMeeting =
      meetingsRef.current.find((m) => m.id === latestMeeting.id) ?? latestMeeting;

    await runMomGeneration(refreshedMeeting, refreshedSegments.length);
  };

  const handleUploadMedia = async (file: File) => {
    setCaptureError(null);
    setIsMissingAudioError(false);
    setStatusNotice(`Processing "${file.name}" into safe audio segments...`);
    try {
      const sliced = await splitUploadedMediaFile(file, settings.segmentIntervalSec);
      const baseIndex = segmentsRef.current.length;
      const existingDuration = segmentsRef.current.reduce(
        (max, s) => Math.max(max, s.endOffsetSec),
        0
      );

      const newRecords: AudioSegmentRecord[] = sliced.map((chunk, i) => ({
        id: createId('seg'),
        meetingId: activeMeeting.id,
        index: baseIndex + i,
        startOffsetSec: existingDuration + chunk.startOffsetSec,
        endOffsetSec: existingDuration + chunk.endOffsetSec,
        durationSec: chunk.durationSec,
        mimeType: chunk.blob.type || 'audio/wav',
        sizeBytes: chunk.blob.size,
        rmsDb: chunk.rmsDb,
        peak: chunk.peak,
        status: 'recorded',
        blob: chunk.blob,
        createdAt: new Date().toISOString()
      }));

      for (const rec of newRecords) {
        await saveSegment(rec).catch(() => {});
      }

      const totalDur = newRecords.reduce(
        (max, s) => Math.max(max, s.endOffsetSec),
        activeMeeting.durationSec
      );
      setSegments((prev) => [...prev, ...newRecords]);
      upsertAndPersistMeeting(activeMeeting.id, (m) => ({
        ...m,
        durationSec: Math.round(totalDur),
        title:
          m.title === 'Untitled Meeting' ? file.name.replace(/\.[^.]+$/, '') : m.title
      }));
      setStatusNotice(
        `Prepared ${newRecords.length} segment(s) from "${file.name}". Ready to transcribe or draft MOM.`
      );
    } catch (err) {
      setCaptureError(err instanceof Error ? err.message : String(err));
      setStatusNotice(null);
    }
  };

  const handleSaveSettings = (next: ProviderSettings) => {
    setSettings(next);
    saveSettings(next);
  };

  const handleUpdateMom = (updatedMom: MomDocument) => {
    upsertAndPersistMeeting(activeMeeting.id, (m) => ({
      ...m,
      mom: updatedMom
    }));
  };

  return (
    <div className="app-shell">
      <Sidebar
        meetings={meetings}
        activeMeetingId={activeMeeting.id}
        settings={settings}
        isRecording={isRecording || isPaused}
        onSelectMeeting={handleSelectMeeting}
        onNewMeeting={handleNewMeeting}
        onLoadDemo={handleLoadDemo}
        onImportBackup={handleImportBackup}
        onDeleteMeeting={handleDeleteMeeting}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="main-area">
        <header className="topbar no-print">
          <nav className="nav-tabs" aria-label="Workspace views">
            <button
              type="button"
              className={`nav-tab ${activeTab === 'capture' ? 'active' : ''}`}
              onClick={() => setActiveTab('capture')}
            >
              <Mic size={15} /> Capture &amp; Listen
            </button>
            <button
              type="button"
              className={`nav-tab ${activeTab === 'transcript' ? 'active' : ''}`}
              onClick={() => setActiveTab('transcript')}
            >
              <FileAudio size={15} /> Audio &amp; Transcript ({activeMeeting.transcriptLines.length})
            </button>
            <button
              type="button"
              className={`nav-tab ${activeTab === 'mom' ? 'active' : ''}`}
              onClick={() => setActiveTab('mom')}
            >
              <FileText size={15} /> Drafted MOM {activeMeeting.mom ? '✓' : ''}
            </button>
          </nav>

          <div className="topbar-right">
            <span className="badge badge-indigo">{activeMeeting.platform}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings size={14} /> AI Settings
            </button>
          </div>
        </header>

        <main className="main-scroll">
          <div className="content-container">
            <RecoveryBanner
              interruptedSessions={interruptedSessions}
              onRecoverSession={async (recovered) => {
                setInterruptedSessions((prev) => prev.filter((m) => m.id !== recovered.id));
                const next = { ...recovered, status: 'paused' as const };
                await saveMeeting(next).catch(() => {});
                setMeetings((prev) => prev.map((m) => (m.id === next.id ? next : m)));
                await handleSelectMeeting(next.id);
                setActiveTab('capture');
              }}
              onDismissInterrupted={async (id) => {
                setInterruptedSessions((prev) => prev.filter((m) => m.id !== id));
                const target = meetings.find((m) => m.id === id);
                if (target) {
                  const patched = { ...target, status: 'interrupted' as const };
                  await saveMeeting(patched).catch(() => {});
                  setMeetings((prev) => prev.map((m) => (m.id === id ? patched : m)));
                }
              }}
              captureError={captureError}
              isMissingAudioError={isMissingAudioError}
              onRetryCaptureWithAudio={() => startCaptureWithMode()}
              onFallbackMicOnly={() => startCaptureWithMode('mic_only')}
              onDismissError={() => {
                setCaptureError(null);
                setIsMissingAudioError(false);
              }}
            />

            {statusNotice && (
              <div className="alert alert-info no-print" role="status">
                <span>{statusNotice}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setStatusNotice(null)}
                >
                  Dismiss
                </button>
              </div>
            )}

            {activeTab === 'capture' && (
              <CapturePanel
                session={activeMeeting}
                segments={segments}
                isRecording={isRecording}
                isPaused={isPaused}
                isGenerating={isGenerating}
                diagnostics={diagnostics}
                liveInterimText={liveInterimText}
                onUpdateSession={(patch) =>
                  upsertAndPersistMeeting(activeMeeting.id, (m) => ({ ...m, ...patch }))
                }
                onStartRecording={() => startCaptureWithMode()}
                onPauseRecording={handlePauseRecording}
                onResumeRecording={handleResumeRecording}
                onStopAndDraft={handleStopAndDraftMom}
                onToggleMicMute={handleToggleMicMute}
                onAddBookmark={handleAddBookmark}
                onOpenTranscriptTab={() => setActiveTab('transcript')}
                onOpenMomTab={() => setActiveTab('mom')}
              />
            )}

            {activeTab === 'transcript' && (
              <TranscriptPanel
                session={activeMeeting}
                segments={segments}
                isGenerating={isGenerating}
                isTranscribingBatch={isTranscribingBatch}
                onUploadMedia={handleUploadMedia}
                onTranscribeSegment={async (segmentId) => {
                  const seg = segments.find((s) => s.id === segmentId);
                  if (!seg) return;
                  const { sttProvider } = resolveEffectiveProviders(settingsRef.current);
                  if (
                    sttProvider === 'offline' ||
                    !hasRequiredApiKey(settingsRef.current, sttProvider)
                  ) {
                    setCaptureError(
                      'Select Local In-Browser Whisper (Free) or configure Gemini, OpenAI, or Groq in AI Settings to transcribe audio segments.'
                    );
                    setIsMissingAudioError(false);
                    return;
                  }
                  await transcribeOneSegment(
                    activeMeeting.id,
                    seg,
                    activeMeeting.attendeesText
                  );
                }}
                onTranscribeAllPending={() => {
                  const { sttProvider } = resolveEffectiveProviders(settingsRef.current);
                  if (
                    sttProvider === 'offline' ||
                    !hasRequiredApiKey(settingsRef.current, sttProvider)
                  ) {
                    setCaptureError(
                      'Select Local In-Browser Whisper (Free) or configure Gemini, OpenAI, or Groq in AI Settings to transcribe audio segments.'
                    );
                    setIsMissingAudioError(false);
                    return;
                  }
                  return transcribeAllPendingSegments(activeMeeting);
                }}
                onUpdateRawTranscript={(rawText) =>
                  upsertAndPersistMeeting(activeMeeting.id, (m) => ({
                    ...m,
                    rawTranscriptText: rawText
                  }))
                }
                onUpdateTranscriptLines={(lines) =>
                  upsertAndPersistMeeting(activeMeeting.id, (m) => ({
                    ...m,
                    transcriptLines: lines
                  }))
                }
                onGenerateMom={() => runMomGeneration(activeMeeting, segments.length)}
              />
            )}

            {activeTab === 'mom' && (
              <MomPreviewPanel
                session={activeMeeting}
                isGenerating={isGenerating}
                progress={progress}
                onChangeTemplate={(tpl: MomTemplateId) =>
                  upsertAndPersistMeeting(activeMeeting.id, (m) => ({ ...m, template: tpl }))
                }
                onGenerateMom={() => runMomGeneration(activeMeeting, segments.length)}
                onUpdateMom={handleUpdateMom}
              />
            )}
          </div>
        </main>
      </div>

      <SettingsModal
        key={settingsOpen ? 'open' : 'closed'}
        isOpen={settingsOpen}
        settings={settings}
        onSave={handleSaveSettings}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}

export default App;
