export type MeetingPlatform =
  | 'Microsoft Teams'
  | 'Google Meet'
  | 'Zoom'
  | 'Webex'
  | 'Slack / Discord'
  | 'In-Person / Other';

export type AudioCaptureMode =
  | 'meeting_and_mic'
  | 'meeting_only'
  | 'mic_only'
  | 'upload'
  | 'transcript_only';

export type MomTemplateId =
  | 'executive'
  | 'engineering'
  | 'client'
  | 'project'
  | 'standup'
  | 'comprehensive';

export type ProviderId =
  | 'local-whisper'
  | 'gemini'
  | 'openai'
  | 'groq'
  | 'custom'
  | 'offline';

export type MeetingStatus =
  | 'idle'
  | 'recording'
  | 'paused'
  | 'transcribing'
  | 'drafting'
  | 'completed'
  | 'interrupted';

export type SegmentStatus =
  | 'recorded'
  | 'transcribing'
  | 'transcribed'
  | 'silent'
  | 'error';

export interface TranscriptLine {
  id: string;
  timestampSec: number;
  timestampLabel: string;
  speaker: string;
  text: string;
  segmentIndex?: number;
  isInterim?: boolean;
}

export interface AudioSegmentRecord {
  id: string;
  meetingId: string;
  index: number;
  startOffsetSec: number;
  endOffsetSec: number;
  durationSec: number;
  mimeType: string;
  sizeBytes: number;
  rmsDb: number;
  peak: number;
  status: SegmentStatus;
  errorMessage?: string;
  transcriptText?: string;
  lines?: TranscriptLine[];
  blob: Blob;
  createdAt: string;
}

export type BookmarkCategory = 'key_point' | 'decision' | 'action' | 'risk' | 'note';

export interface MeetingBookmark {
  id: string;
  timestampSec: number;
  timestampLabel: string;
  category: BookmarkCategory;
  text: string;
  createdAt: string;
}

export interface FullDraftEntry {
  id: string;
  timestamp: string;
  speaker: string;
  content: string;
  sourceType: 'audio-stt' | 'live-caption' | 'bookmark' | 'note' | 'manual';
}

export interface MomFullDraft {
  generatedAt: string;
  totalWords: number;
  totalEntries: number;
  summaryNote: string;
  entries: FullDraftEntry[];
  rawCombinedDraft: string;
}

export interface MomTopicSection {
  id: string;
  title: string;
  timeRange: string;
  summary: string;
  detailedPoints: string[];
  speakers: string[];
}

export interface MomDecision {
  id: string;
  decision: string;
  rationale: string;
  owner: string;
  timestamp: string;
}

export type ActionPriority = 'High' | 'Medium' | 'Low';
export type ActionStatus = 'Pending' | 'In Progress' | 'Done';

export interface MomActionItem {
  id: string;
  task: string;
  owner: string;
  dueDate: string;
  priority: ActionPriority;
  status: ActionStatus;
  context: string;
  timestamp: string;
}

export interface MomRiskItem {
  id: string;
  issue: string;
  impact: string;
  mitigation: string;
  owner: string;
  timestamp: string;
}

export interface MomQuestionItem {
  id: string;
  question: string;
  raisedBy: string;
  context: string;
  timestamp: string;
}

export interface MomCoverageMetrics {
  totalSegments: number;
  coveredSegments: number;
  totalWords: number;
  completenessPct: number;
  method: 'ai-map-reduce' | 'ai-single-pass' | 'offline-heuristic';
}

export interface MomDocument {
  id: string;
  generatedAt: string;
  template: MomTemplateId;
  providerUsed: ProviderId;
  modelUsed: string;
  title: string;
  dateLabel: string;
  timeLabel: string;
  durationLabel: string;
  platform: MeetingPlatform;
  attendees: string[];
  agenda: string;
  executiveSummary: string;
  keyTakeaways: string[];
  topics: MomTopicSection[];
  decisions: MomDecision[];
  actionItems: MomActionItem[];
  risksAndBlockers: MomRiskItem[];
  openQuestions: MomQuestionItem[];
  nextMeetingNotes: string;
  fullDraft?: MomFullDraft;
  coverage: MomCoverageMetrics;
}

export interface MeetingSession {
  id: string;
  title: string;
  platform: MeetingPlatform;
  captureMode: AudioCaptureMode;
  template: MomTemplateId;
  attendeesText: string;
  agenda: string;
  status: MeetingStatus;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  endedAt?: string;
  durationSec: number;
  segmentIntervalSec: number;
  bookmarks: MeetingBookmark[];
  quickNotes: string;
  transcriptLines: TranscriptLine[];
  rawTranscriptText: string;
  fullDraft?: MomFullDraft;
  mom?: MomDocument;
}

export interface ProviderSettings {
  primaryProvider: ProviderId;
  useSeparateProviders: boolean;
  sttProvider: ProviderId;
  llmProvider: ProviderId;
  localWhisperModel: string;
  geminiApiKey: string;
  geminiModel: string;
  geminiSttModel: string;
  openaiApiKey: string;
  openaiModel: string;
  openaiSttModel: string;
  groqApiKey: string;
  groqModel: string;
  groqSttModel: string;
  customBaseUrl: string;
  customApiKey: string;
  customModel: string;
  customSttModel: string;
  rememberKeysInBrowser: boolean;
  autoTranscribeLive: boolean;
  segmentIntervalSec: number;
  skipSilentSegments: boolean;
  defaultTemplate: MomTemplateId;
  language: string;
}

export interface CaptureDiagnostics {
  hasMeetingAudio: boolean;
  hasMicAudio: boolean;
  meetingLevel: number; // 0..1
  micLevel: number; // 0..1
  mixedLevel: number; // 0..1
  silenceWarning: boolean;
  micMuted: boolean;
  sourceLabel: string;
}

export interface GenerationProgress {
  phase:
    | 'idle'
    | 'transcribing'
    | 'drafting_verbatim'
    | 'mapping'
    | 'reducing'
    | 'verifying'
    | 'done'
    | 'error';
  message: string;
  current: number;
  total: number;
}

export interface SegmentMapLedger {
  chunkIndex: number;
  timeRange: string;
  topics: Array<{
    title: string;
    timeRange: string;
    summary: string;
    detailedPoints: string[];
    speakers: string[];
  }>;
  decisions: Array<{
    decision: string;
    rationale: string;
    owner: string;
    timestamp: string;
  }>;
  actionItems: Array<{
    task: string;
    owner: string;
    dueDate: string;
    priority: ActionPriority;
    context: string;
    timestamp: string;
  }>;
  risksAndBlockers: Array<{
    issue: string;
    impact: string;
    mitigation: string;
    owner: string;
    timestamp: string;
  }>;
  openQuestions: Array<{
    question: string;
    raisedBy: string;
    context: string;
    timestamp: string;
  }>;
}
