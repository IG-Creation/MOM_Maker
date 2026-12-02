import type { MeetingSession } from '../types/mom';
import { createEmptyMeeting } from '../storage/db';
import { createId } from '../utils/time';

export function createSampleMultiHourMeeting(): MeetingSession {
  const transcriptText = `[00:01:15] Priya Nair: Welcome everyone to the Q1 Platform Scalability & Enterprise Rollout Sync. Today we need to align on our API gateway upgrade, database sharding timeline, customer onboarding SLAs, and SOC2 audit readiness.
[00:04:40] Arjun Mehta: Starting with infrastructure. Current peak latency on the reporting service hit 1,420 milliseconds during Monday's enterprise load test.
[00:08:12] Elena Ross: Is that due to unindexed tenant queries or connection pool exhaustion on PostgreSQL?
[00:11:30] Arjun Mehta: Both. Connection pooling maxed out at 400 connections. Moving read-heavy analytics to a dedicated read replica dropped p95 latency to 210 milliseconds in staging.
[00:16:05] Priya Nair: Agreed—we will deploy PgBouncer transaction pooling plus the dedicated read replica to production before next Wednesday. Arjun owns the Terraform PR by Friday.
[00:28:45] Marcus Chen: Let's discuss Enterprise SSO & Client Onboarding. Three Tier-1 clients requested SAML 2.0 JIT provisioning and custom audit log retention of 365 days.
[00:35:20] Elena Ross: Blocker alert: our current storage bucket lifecycle policy purges raw access logs after 90 days. Changing retention affects compliance sign-off and increases S3 cost by roughly $480 per month.
[00:42:10] Priya Nair: Decision confirmed: approve the $480/month S3 retention budget increase and standardize enterprise audit retention at 365 days. Marcus will update the enterprise pricing FAQ by Tuesday.
[01:05:18] Arjun Mehta: Turning to AI Meeting Pipeline reliability. Multi-hour audio uploads above 25 MB previously timed out on edge gateways.
[01:14:50] Elena Ross: Solution agreed: split recordings client-side into bounded 2-minute segments stored in IndexedDB with overlapping recorder handoff and automatic retry on 429 rate limits.
[01:32:00] Marcus Chen: Risk raised: What happens if a host joins a Microsoft Teams desktop call and forgets to check "Share system audio" in the browser picker?
[01:36:40] Priya Nair: Crucial requirement—we must detect zero audio tracks immediately on stream start, alert the host right away, and run a live silence watchdog with dual volume meters.
[01:58:25] Elena Ross: Open question for security legal: Do we need an explicit consent banner template for EU participants when recording Teams or Google Meet calls?
[02:12:10] Priya Nair: Good catch. Marcus will verify GDPR consent wording with Legal by Thursday and share the approved template.
[02:24:30] Priya Nair: Let's wrap up. Next architecture checkpoint is scheduled for next Thursday at 10:00 AM IST. Arjun will circulate load-test benchmarks beforehand.`;

  const lines = transcriptText.split('\n').map((row, idx) => {
    const match = row.match(/^\[(\d{2}:\d{2}:\d{2})\]\s+([^:]+):\s+(.+)$/);
    const timeStr = match?.[1] ?? '00:00:00';
    const [hh, mm, ss] = timeStr.split(':').map(Number);
    const sec = hh * 3600 + mm * 60 + ss;
    return {
      id: createId('line'),
      timestampSec: sec,
      timestampLabel: timeStr,
      speaker: match?.[2] ?? 'Speaker',
      text: match?.[3] ?? row,
      segmentIndex: Math.floor(idx / 3)
    };
  });

  return createEmptyMeeting({
    title: 'Q1 Platform Scalability & Enterprise Rollout Sync',
    platform: 'Microsoft Teams',
    captureMode: 'meeting_and_mic',
    template: 'executive',
    attendeesText: 'Priya Nair, Arjun Mehta, Elena Ross, Marcus Chen',
    agenda:
      '1. API & Database Scalability\n2. Enterprise SSO & Audit Retention\n3. Multi-Hour Audio Pipeline & Capture Reliability\n4. Compliance & Next Steps',
    status: 'completed',
    durationSec: 8700,
    bookmarks: [
      {
        id: createId('bm'),
        timestampSec: 965,
        timestampLabel: '00:16:05',
        category: 'decision',
        text: 'Deploy PgBouncer + Read Replica by next Wednesday (Owner: Arjun)',
        createdAt: new Date().toISOString()
      },
      {
        id: createId('bm'),
        timestampSec: 2530,
        timestampLabel: '00:42:10',
        category: 'decision',
        text: 'Approved $480/mo budget for 365-day S3 audit log retention',
        createdAt: new Date().toISOString()
      },
      {
        id: createId('bm'),
        timestampSec: 5520,
        timestampLabel: '01:32:00',
        category: 'risk',
        text: 'Prevent silent recording when host forgets "Share system audio" in Teams/Meet',
        createdAt: new Date().toISOString()
      }
    ],
    quickNotes:
      'Follow up with Legal on GDPR meeting recording banner before EU rollout.\nVerify load test p95 latency stays below 250ms.',
    transcriptLines: lines,
    rawTranscriptText: transcriptText
  });
}
