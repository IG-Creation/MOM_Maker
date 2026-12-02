import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PROVIDER_SETTINGS,
  createEmptyMeeting,
  deleteMeeting,
  findInterruptedMeetings,
  getMeeting,
  getSegmentsForMeeting,
  listMeetings,
  loadSettings,
  parseImportedSessionJson,
  saveMeeting,
  saveSegment,
  saveSettings,
  updateSegment
} from '../storage/db';
import type { AudioSegmentRecord } from '../types/mom';

describe('IndexedDB persistence, segment lifecycle, and crash recovery', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    const existing = await listMeetings();
    for (const m of existing) {
      await deleteMeeting(m.id);
    }
  });

  it('persists meetings and ordered audio segments and cleans up both on delete', async () => {
    const meeting = createEmptyMeeting({ title: 'Q2 Product Review', durationSec: 240 });
    await saveMeeting(meeting);

    const seg2: AudioSegmentRecord = {
      id: 'seg_2',
      meetingId: meeting.id,
      index: 1,
      startOffsetSec: 120,
      endOffsetSec: 240,
      durationSec: 120,
      mimeType: 'audio/webm',
      sizeBytes: 1200,
      rmsDb: -18,
      peak: 0.4,
      status: 'recorded',
      blob: new Blob(['second'], { type: 'audio/webm' }),
      createdAt: new Date().toISOString()
    };
    const seg1: AudioSegmentRecord = {
      ...seg2,
      id: 'seg_1',
      index: 0,
      startOffsetSec: 0,
      endOffsetSec: 120,
      blob: new Blob(['first'], { type: 'audio/webm' })
    };

    await saveSegment(seg2);
    await saveSegment(seg1);

    const fetched = await getMeeting(meeting.id);
    expect(fetched?.title).toBe('Q2 Product Review');

    const segments = await getSegmentsForMeeting(meeting.id);
    expect(segments.map((s) => s.id)).toEqual(['seg_1', 'seg_2']);

    await updateSegment('seg_1', { status: 'transcribed', transcriptText: 'Hello' });
    const updatedSegments = await getSegmentsForMeeting(meeting.id);
    expect(updatedSegments[0].status).toBe('transcribed');

    await deleteMeeting(meeting.id);
    expect(await getMeeting(meeting.id)).toBeUndefined();
    expect(await getSegmentsForMeeting(meeting.id)).toHaveLength(0);
  });

  it('detects interrupted sessions stuck in recording or paused status', async () => {
    const active = createEmptyMeeting({ title: 'Crashed Call', status: 'recording' });
    const completed = createEmptyMeeting({ title: 'Finished Call', status: 'completed' });
    await saveMeeting(active);
    await saveMeeting(completed);

    const interrupted = await findInterruptedMeetings();
    expect(interrupted.map((m) => m.title)).toEqual(['Crashed Call']);
  });

  it('respects browser vs session-only API key persistence toggle', () => {
    saveSettings({
      ...DEFAULT_PROVIDER_SETTINGS,
      geminiApiKey: 'AIza-secret-123',
      rememberKeysInBrowser: false
    });

    expect(localStorage.getItem('mom_maker_settings_v1')).not.toContain('AIza-secret-123');
    expect(loadSettings().geminiApiKey).toBe('AIza-secret-123');

    saveSettings({
      ...DEFAULT_PROVIDER_SETTINGS,
      geminiApiKey: 'AIza-persisted-456',
      rememberKeysInBrowser: true
    });
    expect(localStorage.getItem('mom_maker_settings_v1')).toContain('AIza-persisted-456');
  });

  it('validates imported session backup JSON safely', () => {
    const original = createEmptyMeeting({ title: 'Backup Test' });
    const imported = parseImportedSessionJson(JSON.stringify(original));
    expect(imported.title).toBe('Backup Test');
    expect(imported.id).not.toBe(original.id);

    expect(() => parseImportedSessionJson('{bad json')).toThrow('Invalid JSON');
    expect(() => parseImportedSessionJson('{"foo":"bar"}')).toThrow('missing required');
  });
});
