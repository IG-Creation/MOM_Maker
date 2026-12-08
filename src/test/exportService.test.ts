import { describe, expect, it } from 'vitest';
import { buildOfflineMomDocument, normalizeTranscriptLines } from '../services/momEngine';
import {
  escapeHtml,
  exportSessionBackupJson,
  momToClipboardRichHtml,
  momToDocxBlob,
  momToMarkdown,
  momToStandaloneHtml,
  sanitizeFilename
} from '../services/exportService';
import { createSampleMultiHourMeeting } from '../services/sampleData';

describe('MOM export generators (Markdown, HTML, XSS safety, DOCX, JSON)', () => {
  it('generates full Markdown with metadata, discussions, decisions, actions, and risks', () => {
    const sample = createSampleMultiHourMeeting();
    const mom = buildOfflineMomDocument(
      sample,
      normalizeTranscriptLines(sample.transcriptLines, sample.rawTranscriptText),
      5
    );

    const md = momToMarkdown(mom);
    expect(md).toContain(`# Minutes of Meeting: ${mom.title}`);
    expect(md).toContain('## Executive Summary');
    expect(md).toContain('## Detailed Discussion Breakdown');
    expect(md).toContain('## Key Decisions');
    expect(md).toContain('## Action Items');
    expect(md).toContain('## Risks & Blockers');
    expect(md).toContain('## Appendix: Complete Full Meeting Draft');

    const mdWithoutAppendix = momToMarkdown(mom, false);
    expect(mdWithoutAppendix).not.toContain('## Appendix: Complete Full Meeting Draft');
  });

  it('escapes HTML special characters safely in standalone HTML exports to prevent XSS', () => {
    const sample = createSampleMultiHourMeeting();
    sample.title = 'Security <script>alert("xss")</script> & Sync';
    const mom = buildOfflineMomDocument(
      sample,
      normalizeTranscriptLines(sample.transcriptLines, sample.rawTranscriptText)
    );

    expect(escapeHtml('<script>')).toBe('&lt;script&gt;');
    const html = momToStandaloneHtml(mom);
    expect(html).not.toContain('<script>alert("xss")</script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(momToClipboardRichHtml(mom)).toContain('&amp; Sync');
  });

  it('produces a valid binary .docx ZIP archive containing meeting document structure', async () => {
    const sample = createSampleMultiHourMeeting();
    const mom = buildOfflineMomDocument(
      sample,
      normalizeTranscriptLines(sample.transcriptLines, sample.rawTranscriptText)
    );

    const docxBlob = await momToDocxBlob(mom);
    expect(docxBlob.size).toBeGreaterThan(2000);
    const header = new Uint8Array(await docxBlob.slice(0, 2).arrayBuffer());
    // DOCX is a ZIP container starting with 'PK' (0x50, 0x4B)
    expect(header[0]).toBe(0x50);
    expect(header[1]).toBe(0x4b);
  });

  it('sanitizes filenames and exports valid JSON backup', () => {
    expect(sanitizeFilename('Q1 Sync / Teams: API & Scale!')).toBe('Q1_Sync_Teams_API_Scale');
    const sample = createSampleMultiHourMeeting();
    const json = exportSessionBackupJson(sample);
    const parsed = JSON.parse(json) as { title: string };
    expect(parsed.title).toBe(sample.title);
  });
});
