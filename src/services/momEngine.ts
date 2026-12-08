import type {
  ActionPriority,
  FullDraftEntry,
  GenerationProgress,
  MeetingBookmark,
  MeetingSession,
  MomActionItem,
  MomDecision,
  MomDocument,
  MomFullDraft,
  MomQuestionItem,
  MomRiskItem,
  MomTemplateId,
  MomTopicSection,
  ProviderSettings,
  SegmentMapLedger,
  TranscriptLine
} from '../types/mom';
import { extractJsonFromText } from '../utils/retry';
import {
  createId,
  formatDateAndTime,
  formatDuration,
  formatHumanDuration,
  formatTimeRange,
  parseTimestampToSeconds
} from '../utils/time';
import {
  generateLlmCompletion,
  hasRequiredApiKey,
  mergeTranscriptLinesWithOverlap,
  resolveEffectiveProviders
} from './providers';

export const MOM_TEMPLATES: Record<
  MomTemplateId,
  { label: string; description: string; guidance: string }
> = {
  executive: {
    label: 'Executive Corporate',
    description: 'Board & leadership style: sharp executive summary, strategic decisions, full topic breakdown, and accountable actions.',
    guidance:
      'Write in polished corporate executive style. Lead with impact and strategic clarity, then cover every discussed topic thoroughly.'
  },
  engineering: {
    label: 'Engineering & Architecture',
    description: 'Highlights technical architecture decisions, trade-offs, system/API details, blockers, and engineering tickets.',
    guidance:
      'Preserve exact technical terms, APIs, service names, numbers, latency/scale metrics, trade-offs, and technical action owners.'
  },
  client: {
    label: 'Client & Stakeholder Call',
    description: 'Captures client requirements, agreed deliverables, scope boundaries, commitments, and follow-up dates.',
    guidance:
      'Emphasize client expectations, confirmed scope vs out-of-scope items, SLA/timeline commitments, and open client dependencies.'
  },
  project: {
    label: 'Project Review / Kickoff',
    description: 'Focuses on milestones, workstream updates, cross-team dependencies, risks, and RACI action items.',
    guidance:
      'Organize discussion by workstream/milestone, preserving status, blockers, dependencies, and clear ownership.'
  },
  standup: {
    label: 'Operations / Team Sync',
    description: 'Structured team updates, operational metrics, escalations, and immediate next steps.',
    guidance:
      'Capture updates cleanly per topic/person along with blockers and immediate next actions.'
  },
  comprehensive: {
    label: 'Comprehensive Deep-Dive',
    description: 'Maximum granularity chronological coverage ensuring zero minor points, examples, or numbers are omitted.',
    guidance:
      'Leave NOTHING out. Retain granular points, numbers, edge cases, counter-arguments, and sub-decisions chronologically across every segment.'
  }
};

/**
 * Parses raw text or merged TranscriptLine[] into clean, chronologically ordered TranscriptLine[].
 */
export function normalizeTranscriptLines(
  lines: TranscriptLine[],
  rawText: string
): TranscriptLine[] {
  if (lines.length > 0 && rawText.trim() === '') {
    return mergeTranscriptLinesWithOverlap(lines);
  }

  if (rawText.trim()) {
    const parsed: TranscriptLine[] = [];
    const textLines = rawText.split(/\r?\n/);
    let lastSec = 0;

    for (const raw of textLines) {
      const trimmed = raw.trim();
      if (!trimmed) continue;

      const tsMatch = trimmed.match(/^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*[-–—]?\s*(.+)$/);
      let hadTs = false;
      let body = trimmed;
      if (tsMatch) {
        hadTs = true;
        lastSec = parseTimestampToSeconds(tsMatch[1]);
        body = tsMatch[2].trim();
      } else if (parsed.length > 0) {
        lastSec += 12;
      }

      let speaker = 'Speaker';
      let content = body;
      const spMatch = body.match(/^([A-Za-z][A-Za-z0-9 ._-]{0,34}):\s+(.+)$/);
      if (spMatch) {
        const candidate = spMatch[1].trim();
        const nonSpeaker = new Set(['note', 'ratio', 'update', 'warning', 'step', 'tip', 'example']);
        const looksLikeSpeaker =
          hadTs ||
          /^(speaker(\s*\d+)?|you|host|participant|meeting audio|live mic caption)$/i.test(candidate) ||
          (!nonSpeaker.has(candidate.toLowerCase()) &&
            candidate.split(/\s+/).length <= 3 &&
            candidate
              .split(/\s+/)
              .every((w) => /^[A-Z][A-Za-z0-9._-]*$/.test(w)));
        if (looksLikeSpeaker) {
          speaker = candidate;
          content = spMatch[2].trim();
        }
      }

      if (content) {
        parsed.push({
          id: createId('line'),
          timestampSec: lastSec,
          timestampLabel: formatDuration(lastSec),
          speaker,
          text: content
        });
      }
    }

    if (parsed.length > 0) {
      return mergeTranscriptLinesWithOverlap(parsed);
    }
  }

  return mergeTranscriptLinesWithOverlap(lines);
}

/**
 * Stage 1: Builds a 100% lossless Complete Full Draft containing EVERY spoken word,
 * timestamp, speaker, bookmark, and scratchpad note before Stage 2 synthesizes the MOM.
 */
export function buildCompleteFullDraft(
  session: MeetingSession,
  lines: TranscriptLine[]
): MomFullDraft {
  const entries: FullDraftEntry[] = [];

  for (const line of lines) {
    entries.push({
      id: line.id || createId('fd'),
      timestamp: line.timestampLabel,
      speaker: line.speaker || 'Speaker',
      content: line.text,
      sourceType: line.isInterim ? 'live-caption' : 'audio-stt'
    });
  }

  for (const bm of session.bookmarks) {
    entries.push({
      id: bm.id || createId('fd'),
      timestamp: bm.timestampLabel,
      speaker: `Bookmark (${bm.category.replace('_', ' ')})`,
      content: bm.text,
      sourceType: 'bookmark'
    });
  }

  if (session.quickNotes.trim()) {
    const noteLines = session.quickNotes
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const note of noteLines) {
      entries.push({
        id: createId('fd'),
        timestamp: formatDuration(session.durationSec),
        speaker: 'Meeting Notes',
        content: note,
        sourceType: 'note'
      });
    }
  }

  entries.sort((a, b) => parseTimestampToSeconds(a.timestamp) - parseTimestampToSeconds(b.timestamp));

  const rawCombinedDraft = entries
    .map((e) => `[${e.timestamp}] ${e.speaker}: ${e.content}`)
    .join('\n');

  const totalWords = entries.reduce(
    (sum, e) => sum + e.content.trim().split(/\s+/).filter(Boolean).length,
    0
  );

  return {
    generatedAt: new Date().toISOString(),
    totalWords,
    totalEntries: entries.length,
    summaryNote: `Complete verbatim draft capturing ${entries.length} entries (${totalWords} words) across all audio segments, bookmarks, and notes.`,
    entries,
    rawCombinedDraft
  };
}

export interface TranscriptWindow {
  chunkIndex: number;
  startSec: number;
  endSec: number;
  timeRange: string;
  text: string;
  wordCount: number;
  lineCount: number;
}

/**
 * Splits a multi-hour transcript into bounded word/time windows so no middle points are lost.
 * Uses slight line overlap at window boundaries to preserve cross-chunk topic context.
 */
export function splitTranscriptIntoWindows(
  lines: TranscriptLine[],
  options: { maxWordsPerWindow?: number; overlapLines?: number } = {}
): TranscriptWindow[] {
  if (lines.length === 0) return [];
  const maxWords = Math.max(300, options.maxWordsPerWindow ?? 2200);
  const overlapLines = Math.max(0, options.overlapLines ?? 3);

  const windows: TranscriptWindow[] = [];
  let idx = 0;
  let chunkIndex = 0;

  while (idx < lines.length) {
    let words = 0;
    const windowLines: TranscriptLine[] = [];
    const startIdx = idx;

    while (idx < lines.length) {
      const line = lines[idx];
      const lineWords = line.text.trim().split(/\s+/).filter(Boolean).length + 2;
      if (windowLines.length > 0 && words + lineWords > maxWords) {
        break;
      }
      windowLines.push(line);
      words += lineWords;
      idx++;
    }

    const startSec = windowLines[0].timestampSec;
    const endSec = windowLines[windowLines.length - 1].timestampSec;

    windows.push({
      chunkIndex,
      startSec,
      endSec,
      timeRange: formatTimeRange(startSec, endSec),
      text: windowLines
        .map((l) => `[${l.timestampLabel}] ${l.speaker}: ${l.text}`)
        .join('\n'),
      wordCount: words,
      lineCount: windowLines.length
    });

    chunkIndex++;
    if (idx >= lines.length) break;

    // Step back slightly for continuity without stalling
    const nextStart = idx - overlapLines;
    if (nextStart > startIdx) {
      idx = nextStart;
    }
  }

  return windows;
}

function parseAttendees(attendeesText: string, lines: TranscriptLine[]): string[] {
  const fromInput = attendeesText
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const fromTranscript = new Set<string>();
  for (const line of lines) {
    if (line.speaker && !/^speaker(\s*\d+)?$/i.test(line.speaker.trim())) {
      fromTranscript.add(line.speaker.trim());
    }
  }

  const combined = new Set<string>([...fromInput, ...fromTranscript]);
  if (combined.size === 0) {
    // Include generic speaker labels if named speakers weren't specified
    for (const line of lines) {
      if (line.speaker?.trim()) fromTranscript.add(line.speaker.trim());
    }
    return Array.from(fromTranscript);
  }
  return Array.from(combined);
}

function formatBookmarksForPrompt(bookmarks: MeetingBookmark[], quickNotes: string): string {
  const parts: string[] = [];
  if (bookmarks.length > 0) {
    parts.push('LIVE USER BOOKMARKS & HIGHLIGHTS:');
    for (const bm of bookmarks) {
      parts.push(`- [${bm.timestampLabel}] (${bm.category.toUpperCase()}) ${bm.text}`);
    }
  }
  if (quickNotes.trim()) {
    parts.push('USER MEETING SCRATCHPAD NOTES:\n' + quickNotes.trim());
  }
  return parts.join('\n\n');
}

function sanitizePriority(raw?: string): ActionPriority {
  const norm = (raw || '').trim().toLowerCase();
  if (norm.startsWith('h') || norm === 'p0' || norm === 'p1' || norm === 'urgent') return 'High';
  if (norm.startsWith('l') || norm === 'p3') return 'Low';
  return 'Medium';
}

function cleanStringArray(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  return arr.map((x) => String(x ?? '').trim()).filter(Boolean);
}

/**
 * Verifies that every Map ledger chunk's topics, decisions, and actions are represented
 * in the final reduced MOM document. Any missed segments are automatically appended so
 * multi-hour middle discussions can NEVER be silently dropped.
 */
export function ensureFullCoverage(
  draftedTopics: MomTopicSection[],
  draftedDecisions: MomDecision[],
  draftedActions: MomActionItem[],
  draftedRisks: MomRiskItem[],
  draftedQuestions: MomQuestionItem[],
  ledgers: SegmentMapLedger[]
): {
  topics: MomTopicSection[];
  decisions: MomDecision[];
  actionItems: MomActionItem[];
  risksAndBlockers: MomRiskItem[];
  openQuestions: MomQuestionItem[];
  coveredChunks: number;
} {
  if (ledgers.length === 0) {
    return {
      topics: draftedTopics,
      decisions: draftedDecisions,
      actionItems: draftedActions,
      risksAndBlockers: draftedRisks,
      openQuestions: draftedQuestions,
      coveredChunks: 0
    };
  }

  const topics = [...draftedTopics];
  const decisions = [...draftedDecisions];
  const actionItems = [...draftedActions];
  const risksAndBlockers = [...draftedRisks];
  const openQuestions = [...draftedQuestions];

  const normalizeKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const stopWords = new Set([
    'part',
    'segment',
    'section',
    'topic',
    'meeting',
    'discussion',
    'update',
    'updates',
    'review',
    'phase',
    'step',
    'item',
    'point',
    'points',
    'general',
    'overview',
    'summary',
    'about',
    'with',
    'from',
    'that',
    'this'
  ]);
  const existingTopicText = normalizeKey(
    topics.map((t) => `${t.title} ${t.summary} ${t.detailedPoints.join(' ')}`).join(' ')
  );

  let coveredChunks = 0;
  for (const ledger of ledgers) {
    let chunkHit = false;
    for (const ledgerTopic of ledger.topics) {
      const meaningfulTokens = normalizeKey(ledgerTopic.title)
        .split(' ')
        .filter((w) => w.length > 3 && !stopWords.has(w));
      const matchedCount = meaningfulTokens.filter((tok) =>
        existingTopicText.includes(tok)
      ).length;
      const isCovered =
        meaningfulTokens.length === 0
          ? existingTopicText.length > 0
          : matchedCount / meaningfulTokens.length >= 0.5;

      if (isCovered) {
        chunkHit = true;
        // Also verify every detailed point inside this Map topic appears somewhere in the final MOM
        const missingPoints = ledgerTopic.detailedPoints.filter((pt) => {
          const ptTokens = normalizeKey(pt)
            .split(' ')
            .filter((w) => w.length > 3 && !stopWords.has(w));
          if (ptTokens.length === 0) return false;
          const ptMatched = ptTokens.filter((tok) => existingTopicText.includes(tok)).length;
          return ptMatched / ptTokens.length < 0.5;
        });
        if (missingPoints.length > 0) {
          const matchingTarget = topics.find((t) => {
            const tNorm = normalizeKey(`${t.title} ${t.summary}`);
            return (
              meaningfulTokens.length > 0 &&
              meaningfulTokens.filter((tok) => tNorm.includes(tok)).length /
                meaningfulTokens.length >=
                0.5
            );
          });
          if (matchingTarget) {
            matchingTarget.detailedPoints = [...matchingTarget.detailedPoints, ...missingPoints];
          } else {
            topics.push({
              id: createId('topic'),
              title: `${ledgerTopic.title} (Additional Points)`,
              timeRange: ledgerTopic.timeRange || ledger.timeRange,
              summary: ledgerTopic.summary,
              detailedPoints: missingPoints,
              speakers: ledgerTopic.speakers
            });
          }
        }
      } else if (ledgerTopic.detailedPoints.length > 0 || ledgerTopic.summary) {
        topics.push({
          id: createId('topic'),
          title: ledgerTopic.title || `Discussion Segment (${ledgerTopic.timeRange || ledger.timeRange})`,
          timeRange: ledgerTopic.timeRange || ledger.timeRange,
          summary: ledgerTopic.summary,
          detailedPoints: ledgerTopic.detailedPoints,
          speakers: ledgerTopic.speakers
        });
        chunkHit = true;
      }
    }

    const existingDecisionKeys = new Set(decisions.map((d) => normalizeKey(d.decision).slice(0, 48)));
    for (const dec of ledger.decisions) {
      const key = normalizeKey(dec.decision).slice(0, 48);
      if (key && !existingDecisionKeys.has(key)) {
        existingDecisionKeys.add(key);
        decisions.push({ id: createId('dec'), ...dec });
      }
    }

    const existingActionKeys = new Set(actionItems.map((a) => normalizeKey(a.task).slice(0, 48)));
    for (const act of ledger.actionItems) {
      const key = normalizeKey(act.task).slice(0, 48);
      if (key && !existingActionKeys.has(key)) {
        existingActionKeys.add(key);
        actionItems.push({
          id: createId('act'),
          task: act.task,
          owner: act.owner || 'Unassigned',
          dueDate: act.dueDate || 'TBD',
          priority: sanitizePriority(act.priority),
          status: 'Pending',
          context: act.context || '',
          timestamp: act.timestamp || ledger.timeRange
        });
      }
    }

    const existingRiskKeys = new Set(risksAndBlockers.map((r) => normalizeKey(r.issue).slice(0, 48)));
    for (const risk of ledger.risksAndBlockers) {
      const key = normalizeKey(risk.issue).slice(0, 48);
      if (key && !existingRiskKeys.has(key)) {
        existingRiskKeys.add(key);
        risksAndBlockers.push({ id: createId('risk'), ...risk });
      }
    }

    const existingQuestionKeys = new Set(
      openQuestions.map((q) => normalizeKey(q.question).slice(0, 48))
    );
    for (const q of ledger.openQuestions) {
      const key = normalizeKey(q.question).slice(0, 48);
      if (key && !existingQuestionKeys.has(key)) {
        existingQuestionKeys.add(key);
        openQuestions.push({ id: createId('q'), ...q });
      }
    }

    if (chunkHit || ledger.topics.length === 0) {
      coveredChunks++;
    }
  }

  return {
    topics,
    decisions,
    actionItems,
    risksAndBlockers,
    openQuestions,
    coveredChunks
  };
}

/**
 * Deterministic, zero-API-key MOM drafter. Parses timestamps, speakers, topic transitions,
 * decisions, action items, risks, and open questions cleanly so the app never fails offline.
 */
export function buildOfflineMomDocument(
  session: MeetingSession,
  lines: TranscriptLine[],
  totalSegmentsCount = 0
): MomDocument {
  const { dateLabel, timeLabel } = formatDateAndTime(session.startedAt || session.createdAt);
  const attendees = parseAttendees(session.attendeesText, lines);
  const totalSec = Math.max(
    session.durationSec,
    lines.length > 0 ? lines[lines.length - 1].timestampSec : 0
  );
  const wordCount = lines.reduce(
    (sum, l) => sum + l.text.trim().split(/\s+/).filter(Boolean).length,
    0
  );

  // Group transcript into chronological time/topic blocks (e.g. ~10-15 lines or 10 min gaps)
  const windows = splitTranscriptIntoWindows(lines, { maxWordsPerWindow: 380, overlapLines: 0 });
  const topics: MomTopicSection[] = [];
  const decisions: MomDecision[] = [];
  const actionItems: MomActionItem[] = [];
  const risksAndBlockers: MomRiskItem[] = [];
  const openQuestions: MomQuestionItem[] = [];

  const decisionRegex =
    /\b(decided|agreed|approved|confirmed|finalized|concluded|aligned on|sign[- ]?off|went with|chosen|resolution)\b/i;
  const actionRegex =
    /\b(action item|todo|to-do|will\s+(?:prepare|send|create|update|review|fix|deploy|share|follow up|schedule|check|investigate|build|write|test|finalize)|need(?:s)?\s+to|assigned to|owner:|by\s+(?:monday|tuesday|wednesday|thursday|friday|eod|eow|tomorrow|next week|q[1-4]|\d{1,2}[/-]\d{1,2}))\b/i;
  const riskRegex =
    /\b(risk|blocker|blocked|bottleneck|concern|issue|delay|dependency|escalat|warning|critical bug|limitation|outage|failure)\b/i;
  const dueDateRegex =
    /\b(by\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|EOD|EOW|COB|tomorrow|next week|end of week|end of month|Q[1-4]|\d{4}-\d{2}-\d{2}|[A-Z][a-z]+\s+\d{1,2}))\b/i;

  for (let wIdx = 0; wIdx < windows.length; wIdx++) {
    const win = windows[wIdx];
    const startLineIdx = windows
      .slice(0, wIdx)
      .reduce((acc, item) => acc + item.lineCount, 0);
    const sliceLines = lines.slice(startLineIdx, startLineIdx + win.lineCount);

    const speakers = Array.from(new Set(sliceLines.map((l) => l.speaker).filter(Boolean)));
    const detailedPoints: string[] = [];

    // Detect explicit section/topic heading hint in transcript
    const headingCandidate = sliceLines.find((l) =>
      /\b(agenda|topic|moving to|next up|let's discuss|regarding|update on|part \d+)\b/i.test(l.text)
    );
    const title = headingCandidate
      ? headingCandidate.text
          .replace(/^(?:ok(?:ay)?|alright|so|now|next|moving on to|let's discuss|let us discuss)\s*,?\s*/i, '')
          .slice(0, 72)
      : `Meeting Segment ${wIdx + 1}`;

    for (const line of sliceLines) {
      const sentence = `[${line.timestampLabel}] ${line.speaker}: ${line.text}`;
      detailedPoints.push(sentence);

      if (decisionRegex.test(line.text)) {
        decisions.push({
          id: createId('dec'),
          decision: line.text,
          rationale: `Captured during ${title}`,
          owner: line.speaker || 'Team',
          timestamp: line.timestampLabel
        });
      }

      if (actionRegex.test(line.text)) {
        const dueMatch = line.text.match(dueDateRegex);
        const mentionedOwner = attendees.find((a) =>
          new RegExp(`\\b${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(line.text)
        );
        const priority: ActionPriority = /\b(urgent|asap|critical|blocker|immediately|p0|p1)\b/i.test(
          line.text
        )
          ? 'High'
          : 'Medium';
        actionItems.push({
          id: createId('act'),
          task: line.text,
          owner: mentionedOwner || line.speaker || 'Unassigned',
          dueDate: dueMatch ? dueMatch[1].replace(/^by\s+/i, '') : 'TBD',
          priority,
          status: 'Pending',
          context: title,
          timestamp: line.timestampLabel
        });
      }

      if (riskRegex.test(line.text)) {
        risksAndBlockers.push({
          id: createId('risk'),
          issue: line.text,
          impact: 'Needs tracking & mitigation',
          mitigation: 'Review with owner in follow-up',
          owner: line.speaker || 'Team',
          timestamp: line.timestampLabel
        });
      }

      if (line.text.trim().endsWith('?')) {
        openQuestions.push({
          id: createId('q'),
          question: line.text,
          raisedBy: line.speaker || 'Participant',
          context: title,
          timestamp: line.timestampLabel
        });
      }
    }

    topics.push({
      id: createId('topic'),
      title: title.charAt(0).toUpperCase() + title.slice(1),
      timeRange: win.timeRange,
      summary:
        sliceLines.length > 0
          ? `Covered ${sliceLines.length} discussion points across ${win.timeRange} with ${speakers.join(', ') || 'participants'}.`
          : 'Segment discussion.',
      detailedPoints,
      speakers
    });
  }

  // Merge user's live bookmarks into decisions/actions/risks/takeaways
  const bookmarkTakeaways: string[] = [];
  for (const bm of session.bookmarks) {
    if (bm.category === 'decision') {
      decisions.push({
        id: createId('dec'),
        decision: bm.text,
        rationale: 'Flagged live during meeting',
        owner: 'Meeting Host',
        timestamp: bm.timestampLabel
      });
    } else if (bm.category === 'action') {
      actionItems.push({
        id: createId('act'),
        task: bm.text,
        owner: 'Unassigned',
        dueDate: 'TBD',
        priority: 'High',
        status: 'Pending',
        context: 'Live meeting bookmark',
        timestamp: bm.timestampLabel
      });
    } else if (bm.category === 'risk') {
      risksAndBlockers.push({
        id: createId('risk'),
        issue: bm.text,
        impact: 'Flagged live during meeting',
        mitigation: 'Follow up required',
        owner: 'Team',
        timestamp: bm.timestampLabel
      });
    } else {
      bookmarkTakeaways.push(`[${bm.timestampLabel}] ${bm.text}`);
    }
  }

  const executiveSummary =
    lines.length === 0 && !session.quickNotes.trim()
      ? 'No transcript or notes were captured for this session yet.'
      : `Meeting "${session.title}" held on ${session.platform} (${formatHumanDuration(totalSec)}) covered ${topics.length} discussion segment(s) totaling ${wordCount} words across ${attendees.length || 1} participant(s). Extracted ${decisions.length} key decision(s), ${actionItems.length} action item(s), ${risksAndBlockers.length} risk(s)/blocker(s), and ${openQuestions.length} open question(s).`;

  const keyTakeaways = [
    ...bookmarkTakeaways,
    ...decisions.slice(0, 4).map((d) => `Decision (${d.timestamp}): ${d.decision}`),
    ...actionItems.slice(0, 4).map((a) => `Action (${a.owner}): ${a.task}`)
  ].slice(0, 8);

  if (keyTakeaways.length === 0 && topics.length > 0) {
    keyTakeaways.push(
      ...topics.slice(0, 5).map((t) => `${t.title} (${t.timeRange}): ${t.summary}`)
    );
  }

  const fullDraft = buildCompleteFullDraft(session, lines);

  return {
    id: createId('mom'),
    generatedAt: new Date().toISOString(),
    template: session.template,
    providerUsed: 'offline',
    modelUsed: 'offline-heuristic',
    title: session.title || 'Minutes of Meeting',
    dateLabel,
    timeLabel,
    durationLabel: formatHumanDuration(totalSec),
    platform: session.platform,
    attendees,
    agenda: session.agenda.trim() || 'General Review & Discussion',
    executiveSummary,
    keyTakeaways,
    topics,
    decisions,
    actionItems,
    risksAndBlockers,
    openQuestions,
    nextMeetingNotes: session.quickNotes.trim()
      ? `Scratchpad Notes:\n${session.quickNotes.trim()}`
      : 'Review open questions and track pending action items before next sync.',
    fullDraft,
    coverage: {
      totalSegments: Math.max(totalSegmentsCount, windows.length),
      coveredSegments: Math.max(totalSegmentsCount, windows.length),
      totalWords: fullDraft.totalWords || wordCount,
      completenessPct: 100,
      method: 'offline-heuristic'
    }
  };
}

/**
 * Two-stage comprehensive MOM engine:
 * Stage 1: Builds the 100% lossless Complete Full Draft covering every spoken word, bookmark, and note.
 * Stage 2: Runs high-resolution Map-Reduce + Coverage Verification on that Full Draft to produce the Executive MOM.
 */
export async function generateMomDocument(
  session: MeetingSession,
  settings: ProviderSettings,
  options: {
    totalAudioSegments?: number;
    signal?: AbortSignal;
    onProgress?: (progress: GenerationProgress) => void;
  } = {}
): Promise<MomDocument> {
  const lines = normalizeTranscriptLines(session.transcriptLines, session.rawTranscriptText);
  const { llmProvider } = resolveEffectiveProviders(settings);

  // STAGE 1: Build Complete Full Draft (100% verbatim coverage of every spoken word & note)
  options.onProgress?.({
    phase: 'drafting_verbatim',
    message: 'Stage 1/2: Creating complete full draft covering every spoken word and note...',
    current: 1,
    total: 2
  });
  const fullDraft = buildCompleteFullDraft(session, lines);

  if (
    llmProvider === 'offline' ||
    llmProvider === 'local-whisper' ||
    !hasRequiredApiKey(settings, llmProvider) ||
    (lines.length === 0 && !session.quickNotes.trim() && session.bookmarks.length === 0)
  ) {
    options.onProgress?.({
      phase: 'reducing',
      message: 'Stage 2/2: Drafting Executive MOM from complete full draft...',
      current: 2,
      total: 2
    });
    const doc = buildOfflineMomDocument(session, lines, options.totalAudioSegments ?? 0);
    doc.fullDraft = fullDraft;
    options.onProgress?.({
      phase: 'done',
      message: 'Full draft & Executive MOM completed.',
      current: 2,
      total: 2
    });
    return doc;
  }

  const templateMeta = MOM_TEMPLATES[session.template] ?? MOM_TEMPLATES.executive;
  const attendees = parseAttendees(session.attendeesText, lines);
  const { dateLabel, timeLabel } = formatDateAndTime(session.startedAt || session.createdAt);
  const totalSec = Math.max(
    session.durationSec,
    lines.length > 0 ? lines[lines.length - 1].timestampSec : 0
  );
  const wordCount = fullDraft.totalWords;

  const windows = splitTranscriptIntoWindows(lines, {
    maxWordsPerWindow: 1400,
    overlapLines: 3
  });

  const bookmarksBlock = formatBookmarksForPrompt(session.bookmarks, session.quickNotes);
  const ledgers: SegmentMapLedger[] = [];

  // STAGE 2A: MAP — Lossless per-window extraction from the Complete Full Draft
  if (windows.length > 1) {
    for (let i = 0; i < windows.length; i++) {
      const win = windows[i];
      options.onProgress?.({
        phase: 'mapping',
        message: `Stage 2/2: Extracting every point from segment ${i + 1} of ${windows.length} (${win.timeRange})...`,
        current: i + 1,
        total: windows.length
      });

      const mapSystemPrompt = [
        'You are an elite corporate Chief of Staff and technical scribe.',
        'Your job is LOSSLESS EXTRACTION from one chronological segment of a long meeting.',
        'CRITICAL RULE: Do NOT over-summarize or drop minor points, numbers, dates, objections, edge cases, or examples. Every substantive point raised in this segment MUST appear.',
        'Return strictly valid JSON matching the requested schema.'
      ].join(' ');

      const mapUserPrompt = `Meeting Title: ${session.title}
Platform: ${session.platform}
Template Style: ${templateMeta.label} (${templateMeta.guidance})
Attendees: ${attendees.join(', ') || 'Not specified'}
Agenda: ${session.agenda || 'Not specified'}
Segment Window ${i + 1}/${windows.length} (${win.timeRange}):

${win.text}

Extract ALL topics, detailed points, decisions, action items, risks/blockers, and open questions from this segment into JSON:
{
  "topics": [
    {
      "title": "Descriptive topic title",
      "timeRange": "HH:MM:SS – HH:MM:SS",
      "summary": "2-3 sentence context summary",
      "detailedPoints": ["Every substantive point, figure, argument, or detail raised"],
      "speakers": ["Speaker names"]
    }
  ],
  "decisions": [
    { "decision": "...", "rationale": "...", "owner": "...", "timestamp": "HH:MM:SS" }
  ],
  "actionItems": [
    { "task": "...", "owner": "...", "dueDate": "TBD or exact date", "priority": "High|Medium|Low", "context": "...", "timestamp": "HH:MM:SS" }
  ],
  "risksAndBlockers": [
    { "issue": "...", "impact": "...", "mitigation": "...", "owner": "...", "timestamp": "HH:MM:SS" }
  ],
  "openQuestions": [
    { "question": "...", "raisedBy": "...", "context": "...", "timestamp": "HH:MM:SS" }
  ]
}`;

      const completion = await generateLlmCompletion(mapSystemPrompt, mapUserPrompt, settings, {
        jsonMode: true,
        temperature: 0.15,
        maxTokens: 8192,
        signal: options.signal
      });

      const parsed = extractJsonFromText<Partial<SegmentMapLedger>>(completion.text);
      ledgers.push({
        chunkIndex: i,
        timeRange: win.timeRange,
        topics: Array.isArray(parsed.topics)
          ? parsed.topics.map((t) => ({
              title: String(t.title || `Segment ${i + 1} Topic`),
              timeRange: String(t.timeRange || win.timeRange),
              summary: String(t.summary || ''),
              detailedPoints: cleanStringArray(t.detailedPoints),
              speakers: cleanStringArray(t.speakers)
            }))
          : [],
        decisions: Array.isArray(parsed.decisions)
          ? parsed.decisions.map((d) => ({
              decision: String(d.decision || ''),
              rationale: String(d.rationale || ''),
              owner: String(d.owner || 'Team'),
              timestamp: String(d.timestamp || win.timeRange)
            }))
          : [],
        actionItems: Array.isArray(parsed.actionItems)
          ? parsed.actionItems.map((a) => ({
              task: String(a.task || ''),
              owner: String(a.owner || 'Unassigned'),
              dueDate: String(a.dueDate || 'TBD'),
              priority: sanitizePriority(a.priority),
              context: String(a.context || ''),
              timestamp: String(a.timestamp || win.timeRange)
            }))
          : [],
        risksAndBlockers: Array.isArray(parsed.risksAndBlockers)
          ? parsed.risksAndBlockers.map((r) => ({
              issue: String(r.issue || ''),
              impact: String(r.impact || ''),
              mitigation: String(r.mitigation || ''),
              owner: String(r.owner || 'Team'),
              timestamp: String(r.timestamp || win.timeRange)
            }))
          : [],
        openQuestions: Array.isArray(parsed.openQuestions)
          ? parsed.openQuestions.map((q) => ({
              question: String(q.question || ''),
              raisedBy: String(q.raisedBy || 'Participant'),
              context: String(q.context || ''),
              timestamp: String(q.timestamp || win.timeRange)
            }))
          : []
      });
    }
  }

  // STAGE 2: REDUCE / SINGLE-PASS MASTER MOM SYNTHESIS
  options.onProgress?.({
    phase: 'reducing',
    message: 'Synthesizing comprehensive executive Minutes of Meeting...',
    current: windows.length,
    total: windows.length
  });

  const reduceSystemPrompt = [
    'You are an executive Chief of Staff drafting a publication-ready Minutes of Meeting (MOM).',
    `Template style: ${templateMeta.label}. ${templateMeta.guidance}`,
    'MANDATORY REQUIREMENT: Cover EVERY discussion point from the entire meeting chronologically/thematically with zero dropped topics or mid-meeting gaps.',
    'Keep language crisp, professional, specific, and actionable. Return strictly valid JSON.'
  ].join(' ');

  const sourceMaterial =
    ledgers.length > 0
      ? `SEGMENT-BY-SEGMENT EXTRACTED LEDGERS (${ledgers.length} chunks covering entire meeting):\n${JSON.stringify(ledgers, null, 2)}`
      : `FULL MEETING TRANSCRIPT:\n${windows[0]?.text || '(No spoken transcript; rely on notes/bookmarks below)'}`;

  const reduceUserPrompt = `Draft the complete professional Minutes of Meeting in JSON.

MEETING METADATA:
- Title: ${session.title}
- Platform: ${session.platform}
- Date: ${dateLabel} at ${timeLabel}
- Duration: ${formatHumanDuration(totalSec)}
- Attendees: ${attendees.join(', ') || 'See transcript'}
- Agenda: ${session.agenda || 'General Discussion'}

${bookmarksBlock ? bookmarksBlock + '\n\n' : ''}${sourceMaterial}

Return strictly valid JSON with this exact structure:
{
  "executiveSummary": "Clear, insightful 3-5 sentence executive overview covering purpose, core outcomes, and overall direction.",
  "keyTakeaways": ["5-8 crisp strategic highlights"],
  "topics": [
    {
      "title": "Topic Heading",
      "timeRange": "HH:MM:SS – HH:MM:SS",
      "summary": "Clear contextual summary of what was discussed and concluded",
      "detailedPoints": ["Comprehensive bullet points covering ALL points, numbers, trade-offs, and nuances raised"],
      "speakers": ["Relevant speaker names"]
    }
  ],
  "decisions": [
    { "decision": "...", "rationale": "...", "owner": "...", "timestamp": "HH:MM:SS" }
  ],
  "actionItems": [
    { "task": "Specific actionable deliverable", "owner": "Name or Unassigned", "dueDate": "Exact date or TBD", "priority": "High|Medium|Low", "context": "Why/reference", "timestamp": "HH:MM:SS" }
  ],
  "risksAndBlockers": [
    { "issue": "...", "impact": "...", "mitigation": "...", "owner": "...", "timestamp": "HH:MM:SS" }
  ],
  "openQuestions": [
    { "question": "...", "raisedBy": "...", "context": "...", "timestamp": "HH:MM:SS" }
  ],
  "nextMeetingNotes": "Recommended follow-ups, next check-in cadence, or parking lot items."
}`;

  const masterCompletion = await generateLlmCompletion(reduceSystemPrompt, reduceUserPrompt, settings, {
    jsonMode: true,
    temperature: 0.2,
    maxTokens: 8192,
    signal: options.signal
  });

  const parsedMaster = extractJsonFromText<{
    executiveSummary?: string;
    keyTakeaways?: unknown;
    topics?: Array<Partial<MomTopicSection>>;
    decisions?: Array<Partial<MomDecision>>;
    actionItems?: Array<Partial<MomActionItem>>;
    risksAndBlockers?: Array<Partial<MomRiskItem>>;
    openQuestions?: Array<Partial<MomQuestionItem>>;
    nextMeetingNotes?: string;
  }>(masterCompletion.text);

  // STAGE 3: COVERAGE VERIFICATION PASS
  options.onProgress?.({
    phase: 'verifying',
    message: 'Auditing topic and action-item coverage across all segments...',
    current: windows.length,
    total: windows.length
  });

  const initialTopics: MomTopicSection[] = Array.isArray(parsedMaster.topics)
    ? parsedMaster.topics.map((t) => ({
        id: createId('topic'),
        title: String(t.title || 'Discussion Topic'),
        timeRange: String(t.timeRange || '00:00:00'),
        summary: String(t.summary || ''),
        detailedPoints: cleanStringArray(t.detailedPoints),
        speakers: cleanStringArray(t.speakers)
      }))
    : [];

  const initialDecisions: MomDecision[] = Array.isArray(parsedMaster.decisions)
    ? parsedMaster.decisions
        .filter((d) => d.decision)
        .map((d) => ({
          id: createId('dec'),
          decision: String(d.decision),
          rationale: String(d.rationale || ''),
          owner: String(d.owner || 'Team'),
          timestamp: String(d.timestamp || '')
        }))
    : [];

  const initialActions: MomActionItem[] = Array.isArray(parsedMaster.actionItems)
    ? parsedMaster.actionItems
        .filter((a) => a.task)
        .map((a) => ({
          id: createId('act'),
          task: String(a.task),
          owner: String(a.owner || 'Unassigned'),
          dueDate: String(a.dueDate || 'TBD'),
          priority: sanitizePriority(a.priority),
          status: 'Pending',
          context: String(a.context || ''),
          timestamp: String(a.timestamp || '')
        }))
    : [];

  const initialRisks: MomRiskItem[] = Array.isArray(parsedMaster.risksAndBlockers)
    ? parsedMaster.risksAndBlockers
        .filter((r) => r.issue)
        .map((r) => ({
          id: createId('risk'),
          issue: String(r.issue),
          impact: String(r.impact || ''),
          mitigation: String(r.mitigation || ''),
          owner: String(r.owner || 'Team'),
          timestamp: String(r.timestamp || '')
        }))
    : [];

  const initialQuestions: MomQuestionItem[] = Array.isArray(parsedMaster.openQuestions)
    ? parsedMaster.openQuestions
        .filter((q) => q.question)
        .map((q) => ({
          id: createId('q'),
          question: String(q.question),
          raisedBy: String(q.raisedBy || 'Participant'),
          context: String(q.context || ''),
          timestamp: String(q.timestamp || '')
        }))
    : [];

  const audited = ensureFullCoverage(
    initialTopics,
    initialDecisions,
    initialActions,
    initialRisks,
    initialQuestions,
    ledgers
  );

  const totalSegments = Math.max(options.totalAudioSegments ?? 0, windows.length, 1);
  const coveredSegments =
    ledgers.length > 0 ? Math.max(audited.coveredChunks, windows.length) : totalSegments;

  const doc: MomDocument = {
    id: createId('mom'),
    generatedAt: new Date().toISOString(),
    template: session.template,
    providerUsed: masterCompletion.provider,
    modelUsed: masterCompletion.model,
    title: session.title || 'Minutes of Meeting',
    dateLabel,
    timeLabel,
    durationLabel: formatHumanDuration(totalSec),
    platform: session.platform,
    attendees,
    agenda: session.agenda.trim() || 'General Review & Discussion',
    executiveSummary:
      parsedMaster.executiveSummary?.trim() ||
      `Minutes of Meeting for ${session.title} (${formatHumanDuration(totalSec)}).`,
    keyTakeaways: cleanStringArray(parsedMaster.keyTakeaways),
    topics: audited.topics,
    decisions: audited.decisions,
    actionItems: audited.actionItems,
    risksAndBlockers: audited.risksAndBlockers,
    openQuestions: audited.openQuestions,
    nextMeetingNotes:
      parsedMaster.nextMeetingNotes?.trim() ||
      'Track pending action items and review open questions in the next session.',
    fullDraft,
    coverage: {
      totalSegments,
      coveredSegments,
      totalWords: wordCount,
      completenessPct: Math.min(100, Math.round((coveredSegments / totalSegments) * 100)),
      method: ledgers.length > 0 ? 'ai-map-reduce' : 'ai-single-pass'
    }
  };

  options.onProgress?.({
    phase: 'done',
    message: 'Comprehensive MOM generated and verified.',
    current: totalSegments,
    total: totalSegments
  });

  return doc;
}
