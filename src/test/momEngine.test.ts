import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS, createEmptyMeeting } from '../storage/db';
import {
  buildCompleteFullDraft,
  buildOfflineMomDocument,
  ensureFullCoverage,
  generateMomDocument,
  normalizeTranscriptLines,
  splitTranscriptIntoWindows
} from '../services/momEngine';
import { createSampleMultiHourMeeting } from '../services/sampleData';
import type { SegmentMapLedger, TranscriptLine } from '../types/mom';

describe('MOM engine, multi-hour chunking, Map-Reduce, and coverage guarantees', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('splits multi-hour transcripts into overlapping bounded windows without dropping any lines', () => {
    const lines: TranscriptLine[] = Array.from({ length: 120 }, (_, i) => ({
      id: `line_${i}`,
      timestampSec: i * 90, // spans 3 hours
      timestampLabel: `${String(Math.floor((i * 90) / 3600)).padStart(2, '0')}:${String(
        Math.floor(((i * 90) % 3600) / 60)
      ).padStart(2, '0')}:${String((i * 90) % 60).padStart(2, '0')}`,
      speaker: i % 2 === 0 ? 'Priya' : 'Arjun',
      text: `Discussion point number ${i} covering architecture database scaling SLA deployment review details.`
    }));

    const windows = splitTranscriptIntoWindows(lines, {
      maxWordsPerWindow: 350,
      overlapLines: 2
    });

    expect(windows.length).toBeGreaterThan(2);
    expect(windows[0].text).toContain('Discussion point number 0');
    expect(windows[windows.length - 1].text).toContain('Discussion point number 119');
  });

  it('audits and restores mid-meeting Map ledger topics/decisions/actions dropped during Reduce', () => {
    const ledgers: SegmentMapLedger[] = [
      {
        chunkIndex: 0,
        timeRange: '00:00:00 – 00:45:00',
        topics: [
          {
            title: 'Database Sharding Strategy',
            timeRange: '00:05:00 – 00:30:00',
            summary: 'Evaluated read replicas.',
            detailedPoints: ['p95 latency dropped to 210ms'],
            speakers: ['Arjun']
          }
        ],
        decisions: [
          {
            decision: 'Deploy PgBouncer pooler',
            rationale: 'Connection exhaustion',
            owner: 'Arjun',
            timestamp: '00:25:00'
          }
        ],
        actionItems: [],
        risksAndBlockers: [],
        openQuestions: []
      },
      {
        chunkIndex: 1,
        timeRange: '00:45:00 – 01:30:00',
        topics: [
          {
            title: 'GDPR Consent Banner Compliance',
            timeRange: '01:00:00 – 01:25:00',
            summary: 'EU legal notice rules.',
            detailedPoints: ['Explicit consent banner required before Teams recording'],
            speakers: ['Marcus']
          }
        ],
        decisions: [],
        actionItems: [
          {
            task: 'Confirm GDPR banner wording with Legal',
            owner: 'Marcus',
            dueDate: 'Thursday',
            priority: 'High',
            context: 'EU compliance',
            timestamp: '01:20:00'
          }
        ],
        risksAndBlockers: [
          {
            issue: 'S3 log purge after 90 days violates enterprise SLA',
            impact: 'Compliance blocker',
            mitigation: 'Extend bucket retention to 365 days',
            owner: 'Elena',
            timestamp: '01:10:00'
          }
        ],
        openQuestions: [
          {
            question: 'Should EU guests receive automated email notice?',
            raisedBy: 'Elena',
            context: 'GDPR',
            timestamp: '01:22:00'
          }
        ]
      }
    ];

    // Simulate Reduce model forgetting chunk 1 completely
    const audited = ensureFullCoverage(
      [
        {
          id: 't_0',
          title: 'Database Sharding Strategy',
          timeRange: '00:05:00 – 00:30:00',
          summary: 'Covered replicas.',
          detailedPoints: ['p95 latency 210ms'],
          speakers: ['Arjun']
        }
      ],
      [],
      [],
      [],
      [],
      ledgers
    );

    expect(audited.coveredChunks).toBe(2);
    expect(audited.topics.some((t) => t.title.includes('GDPR'))).toBe(true);
    expect(audited.decisions).toHaveLength(1);
    expect(audited.actionItems[0].task).toContain('GDPR banner');
    expect(audited.risksAndBlockers[0].issue).toContain('S3 log purge');
    expect(audited.openQuestions[0].question).toContain('EU guests');
  });

  it('drafts rich structured MOM in offline deterministic mode including bookmarks and decisions', () => {
    const sample = createSampleMultiHourMeeting();
    const lines = normalizeTranscriptLines(sample.transcriptLines, sample.rawTranscriptText);
    const mom = buildOfflineMomDocument(sample, lines, 12);

    expect(mom.title).toBe(sample.title);
    expect(mom.attendees).toContain('Priya Nair');
    expect(mom.topics.length).toBeGreaterThanOrEqual(1);
    expect(mom.decisions.length).toBeGreaterThan(0);
    expect(mom.actionItems.length).toBeGreaterThan(0);
    expect(mom.risksAndBlockers.length).toBeGreaterThan(0);
    expect(mom.openQuestions.length).toBeGreaterThan(0);
    expect(mom.fullDraft).toBeDefined();
    expect(mom.fullDraft!.totalEntries).toBeGreaterThan(lines.length);
    expect(mom.fullDraft!.rawCombinedDraft).toContain('1,420 milliseconds');
    expect(mom.coverage.completenessPct).toBe(100);
  });

  it('builds a 100% lossless Full Draft containing single-word lines, bookmarks, and notes', () => {
    const meeting = createEmptyMeeting({
      title: 'Word Fidelity Check',
      quickNotes: 'Remember to confirm exact port 8443.',
      bookmarks: [
        {
          id: 'bm_1',
          timestampSec: 45,
          timestampLabel: '00:00:45',
          category: 'key_point',
          text: 'Single word reply accepted',
          createdAt: new Date().toISOString()
        }
      ]
    });
    const lines: TranscriptLine[] = [
      {
        id: 'l_1',
        timestampSec: 12,
        timestampLabel: '00:00:12',
        speaker: 'Priya',
        text: 'Yes.'
      },
      {
        id: 'l_2',
        timestampSec: 20,
        timestampLabel: '00:00:20',
        speaker: 'Arjun',
        text: '42.'
      }
    ];
    const draft = buildCompleteFullDraft(meeting, lines);
    expect(draft.totalEntries).toBe(4);
    expect(draft.rawCombinedDraft).toContain('Yes.');
    expect(draft.rawCombinedDraft).toContain('42.');
    expect(draft.rawCombinedDraft).toContain('Single word reply accepted');
    expect(draft.rawCombinedDraft).toContain('port 8443');
  });

  it('handles empty transcripts gracefully without throwing', async () => {
    const empty = createEmptyMeeting({ title: 'Empty Check' });
    const mom = await generateMomDocument(empty, {
      ...DEFAULT_PROVIDER_SETTINGS,
      primaryProvider: 'offline'
    });
    expect(mom.title).toBe('Empty Check');
    expect(mom.executiveSummary).toContain('No transcript or notes');
    expect(mom.topics).toHaveLength(0);
  });

  it('executes full Map-Reduce pipeline with AI provider on multi-window transcript', async () => {
    // Construct a transcript large enough for 2 Map windows (> 2200 words)
    const bigLines: TranscriptLine[] = Array.from({ length: 180 }, (_, idx) => ({
      id: `l_${idx}`,
      timestampSec: idx * 30,
      timestampLabel: `00:${String(Math.floor((idx * 30) / 60)).padStart(2, '0')}:${String(
        (idx * 30) % 60
      ).padStart(2, '0')}`,
      speaker: idx % 2 === 0 ? 'Priya' : 'Arjun',
      text: `Segment detail ${idx}: reviewing infrastructure throughput, caching strategy, deployment checklist, and customer SLA goals across regions.`
    }));

    const session = createEmptyMeeting({
      title: '3-Hour Architecture Review',
      durationSec: 5400,
      transcriptLines: bigLines
    });

    const mapResponse1 = {
      topics: [
        {
          title: 'Part 1: Caching Layer',
          timeRange: '00:00:00 – 00:45:00',
          summary: 'Redis cluster sizing.',
          detailedPoints: ['Added 3 read replicas'],
          speakers: ['Priya']
        }
      ],
      decisions: [],
      actionItems: [],
      risksAndBlockers: [],
      openQuestions: []
    };

    const mapResponse2 = {
      topics: [
        {
          title: 'Part 2: Regional Failover',
          timeRange: '00:45:00 – 01:30:00',
          summary: 'Multi-region DNS.',
          detailedPoints: ['Active-active failover under 15s'],
          speakers: ['Arjun']
        }
      ],
      decisions: [
        {
          decision: 'Enable multi-region failover',
          rationale: '99.99% SLA',
          owner: 'Arjun',
          timestamp: '01:10:00'
        }
      ],
      actionItems: [
        {
          task: 'Run chaos failover drill',
          owner: 'Arjun',
          dueDate: 'Next Tuesday',
          priority: 'High',
          context: 'DR readiness',
          timestamp: '01:15:00'
        }
      ],
      risksAndBlockers: [],
      openQuestions: []
    };

    const mapResponse3 = {
      topics: [
        {
          title: 'Part 3: Observability & Alerting',
          timeRange: '01:30:00 – 01:45:00',
          summary: 'OpenTelemetry tracing.',
          detailedPoints: ['p99 alert threshold set to 300ms'],
          speakers: ['Priya']
        }
      ],
      decisions: [],
      actionItems: [],
      risksAndBlockers: [],
      openQuestions: []
    };

    const reduceResponse = {
      executiveSummary: 'Comprehensive 3-hour review aligned caching and multi-region failover.',
      keyTakeaways: ['3 Redis replicas', 'Multi-region failover approved'],
      topics: [mapResponse1.topics[0]], // Intentionally omit Part 2 & Part 3 to test coverage audit auto-restoring them!
      decisions: mapResponse2.decisions,
      actionItems: mapResponse2.actionItems,
      risksAndBlockers: [],
      openQuestions: [],
      nextMeetingNotes: 'Review drill report.'
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(mapResponse1) }] } }]
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(mapResponse2) }] } }]
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(mapResponse3) }] } }]
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(reduceResponse) }] } }]
          }),
          { status: 200 }
        )
      );

    vi.stubGlobal('fetch', fetchMock);

    const progressStages: string[] = [];
    const doc = await generateMomDocument(
      session,
      { ...DEFAULT_PROVIDER_SETTINGS, primaryProvider: 'gemini', geminiApiKey: 'AIza-key' },
      {
        totalAudioSegments: 10,
        onProgress: (p) => progressStages.push(p.phase)
      }
    );

    expect(fetchMock).toHaveBeenCalledTimes(4); // 3 Map + 1 Reduce
    expect(doc.coverage.method).toBe('ai-map-reduce');
    expect(doc.topics.some((t) => t.title.includes('Caching Layer'))).toBe(true);
    // Automatically restored by coverage auditor even though Reduce omitted them!
    expect(doc.topics.some((t) => t.title.includes('Regional Failover'))).toBe(true);
    expect(doc.topics.some((t) => t.title.includes('Observability'))).toBe(true);
    expect(doc.fullDraft?.totalEntries).toBe(180);
    expect(doc.actionItems[0].owner).toBe('Arjun');
    expect(progressStages).toContain('drafting_verbatim');
    expect(progressStages).toContain('mapping');
    expect(progressStages).toContain('reducing');
    expect(progressStages).toContain('verifying');
    expect(progressStages).toContain('done');
  });
});
