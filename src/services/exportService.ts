import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} from 'docx';
import type { MeetingSession, MomDocument } from '../types/mom';

export function escapeHtml(input: string): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeFilename(name: string): string {
  return (
    name
      .trim()
      .replace(/[^a-z0-9-_]+/gi, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'Minutes_of_Meeting'
  );
}

function escapeMarkdownCell(text: string): string {
  return String(text ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

export function momToMarkdown(mom: MomDocument, includeFullDraft = true): string {
  const lines: string[] = [];

  lines.push(`# Minutes of Meeting: ${mom.title}`);
  lines.push('');
  lines.push(`- **Date & Time:** ${mom.dateLabel} at ${mom.timeLabel}`);
  lines.push(`- **Duration:** ${mom.durationLabel}`);
  lines.push(`- **Platform:** ${mom.platform}`);
  lines.push(`- **Attendees:** ${mom.attendees.length > 0 ? mom.attendees.join(', ') : 'Not specified'}`);
  lines.push(`- **Agenda:** ${mom.agenda}`);
  lines.push(
    `- **Coverage:** ${mom.coverage.coveredSegments}/${mom.coverage.totalSegments} segments (${mom.coverage.completenessPct}% • ${mom.coverage.totalWords} words)`
  );
  lines.push('');

  lines.push('## Executive Summary');
  lines.push(mom.executiveSummary);
  lines.push('');

  if (mom.keyTakeaways.length > 0) {
    lines.push('## Key Takeaways');
    for (const item of mom.keyTakeaways) {
      lines.push(`- ${item}`);
    }
    lines.push('');
  }

  lines.push('## Detailed Discussion Breakdown');
  if (mom.topics.length === 0) {
    lines.push('_No discussion topics recorded._');
  } else {
    mom.topics.forEach((topic, idx) => {
      lines.push(`### ${idx + 1}. ${topic.title} (${topic.timeRange})`);
      if (topic.speakers.length > 0) {
        lines.push(`_Participants: ${topic.speakers.join(', ')}_`);
      }
      if (topic.summary) {
        lines.push('');
        lines.push(topic.summary);
      }
      if (topic.detailedPoints.length > 0) {
        lines.push('');
        for (const pt of topic.detailedPoints) {
          lines.push(`- ${pt}`);
        }
      }
      lines.push('');
    });
  }

  if (mom.decisions.length > 0) {
    lines.push('## Key Decisions');
    lines.push('| # | Decision | Rationale | Owner | Time |');
    lines.push('| --- | --- | --- | --- | --- |');
    mom.decisions.forEach((dec, i) => {
      lines.push(
        `| ${i + 1} | ${escapeMarkdownCell(dec.decision)} | ${escapeMarkdownCell(dec.rationale)} | ${escapeMarkdownCell(dec.owner)} | ${escapeMarkdownCell(dec.timestamp)} |`
      );
    });
    lines.push('');
  }

  if (mom.actionItems.length > 0) {
    lines.push('## Action Items');
    lines.push('| Status | Task | Owner | Due Date | Priority | Time |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    mom.actionItems.forEach((act) => {
      const box = act.status === 'Done' ? '[x]' : '[ ]';
      lines.push(
        `| ${box} ${act.status} | ${escapeMarkdownCell(act.task)} | ${escapeMarkdownCell(act.owner)} | ${escapeMarkdownCell(act.dueDate)} | ${act.priority} | ${escapeMarkdownCell(act.timestamp)} |`
      );
    });
    lines.push('');
  }

  if (mom.risksAndBlockers.length > 0) {
    lines.push('## Risks & Blockers');
    lines.push('| Issue | Impact | Mitigation | Owner | Time |');
    lines.push('| --- | --- | --- | --- | --- |');
    mom.risksAndBlockers.forEach((r) => {
      lines.push(
        `| ${escapeMarkdownCell(r.issue)} | ${escapeMarkdownCell(r.impact)} | ${escapeMarkdownCell(r.mitigation)} | ${escapeMarkdownCell(r.owner)} | ${escapeMarkdownCell(r.timestamp)} |`
      );
    });
    lines.push('');
  }

  if (mom.openQuestions.length > 0) {
    lines.push('## Open Questions & Parking Lot');
    mom.openQuestions.forEach((q, idx) => {
      lines.push(
        `${idx + 1}. **${q.question}** _(Raised by ${q.raisedBy}${q.timestamp ? ` at ${q.timestamp}` : ''})_${q.context ? ` — ${q.context}` : ''}`
      );
    });
    lines.push('');
  }

  if (mom.nextMeetingNotes) {
    lines.push('## Next Steps & Follow-Up');
    lines.push(mom.nextMeetingNotes);
    lines.push('');
  }

  if (includeFullDraft && mom.fullDraft && mom.fullDraft.entries.length > 0) {
    lines.push('## Appendix: Complete Full Meeting Draft (Every Word & Note)');
    lines.push(`_${mom.fullDraft.summaryNote}_`);
    lines.push('');
    for (const entry of mom.fullDraft.entries) {
      lines.push(`- **[${entry.timestamp}] ${entry.speaker}:** ${entry.content}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function momToClipboardRichHtml(mom: MomDocument, includeFullDraft = true): string {
  const takeawaysHtml = mom.keyTakeaways.length
    ? `<h2 style="color:#1e293b;border-bottom:2px solid #e2e8f0;padding-bottom:4px;margin-top:20px;">Key Takeaways</h2>
       <ul style="padding-left:20px;">${mom.keyTakeaways
         .map((t) => `<li style="margin-bottom:4px;">${escapeHtml(t)}</li>`)
         .join('')}</ul>`
    : '';

  const topicsHtml = mom.topics
    .map(
      (topic, i) => `
      <div style="margin-bottom:16px;padding:12px 14px;background:#f8fafc;border-left:4px solid #4f46e5;border-radius:4px;">
        <div style="font-weight:700;color:#0f172a;font-size:15px;">${i + 1}. ${escapeHtml(topic.title)}
          <span style="font-weight:500;color:#64748b;font-size:12px;margin-left:8px;">(${escapeHtml(topic.timeRange)})</span>
        </div>
        ${topic.summary ? `<p style="margin:6px 0;color:#334155;">${escapeHtml(topic.summary)}</p>` : ''}
        ${
          topic.detailedPoints.length
            ? `<ul style="margin:6px 0 0;padding-left:20px;color:#1e293b;">${topic.detailedPoints
                .map((p) => `<li style="margin-bottom:4px;">${escapeHtml(p)}</li>`)
                .join('')}</ul>`
            : ''
        }
      </div>`
    )
    .join('');

  const decisionsHtml = mom.decisions.length
    ? `<h2 style="color:#1e293b;border-bottom:2px solid #e2e8f0;padding-bottom:4px;margin-top:20px;">Key Decisions</h2>
       <table style="width:100%;border-collapse:collapse;font-size:13px;">
         <thead>
           <tr style="background:#eef2ff;color:#1e1b4b;">
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Decision</th>
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Rationale</th>
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Owner</th>
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Time</th>
           </tr>
         </thead>
         <tbody>
           ${mom.decisions
             .map(
               (d) => `<tr>
                 <td style="padding:8px;border:1px solid #cbd5e1;font-weight:600;">${escapeHtml(d.decision)}</td>
                 <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(d.rationale)}</td>
                 <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(d.owner)}</td>
                 <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(d.timestamp)}</td>
               </tr>`
             )
             .join('')}
         </tbody>
       </table>`
    : '';

  const actionsHtml = mom.actionItems.length
    ? `<h2 style="color:#1e293b;border-bottom:2px solid #e2e8f0;padding-bottom:4px;margin-top:20px;">Action Items</h2>
       <table style="width:100%;border-collapse:collapse;font-size:13px;">
         <thead>
           <tr style="background:#ecfdf5;color:#065f46;">
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Status</th>
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Task</th>
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Owner</th>
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Due Date</th>
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Priority</th>
           </tr>
         </thead>
         <tbody>
           ${mom.actionItems
             .map(
               (a) => `<tr>
                 <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(a.status)}</td>
                 <td style="padding:8px;border:1px solid #cbd5e1;font-weight:600;">${escapeHtml(a.task)}</td>
                 <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(a.owner)}</td>
                 <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(a.dueDate)}</td>
                 <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(a.priority)}</td>
               </tr>`
             )
             .join('')}
         </tbody>
       </table>`
    : '';

  const risksHtml = mom.risksAndBlockers.length
    ? `<h2 style="color:#1e293b;border-bottom:2px solid #e2e8f0;padding-bottom:4px;margin-top:20px;">Risks &amp; Blockers</h2>
       <table style="width:100%;border-collapse:collapse;font-size:13px;">
         <thead>
           <tr style="background:#fff1f2;color:#881337;">
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Issue</th>
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Impact</th>
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Mitigation</th>
             <th style="text-align:left;padding:8px;border:1px solid #cbd5e1;">Owner</th>
           </tr>
         </thead>
         <tbody>
           ${mom.risksAndBlockers
             .map(
               (r) => `<tr>
                 <td style="padding:8px;border:1px solid #cbd5e1;font-weight:600;">${escapeHtml(r.issue)}</td>
                 <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(r.impact)}</td>
                 <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(r.mitigation)}</td>
                 <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(r.owner)}</td>
               </tr>`
             )
             .join('')}
         </tbody>
       </table>`
    : '';

  const questionsHtml = mom.openQuestions.length
    ? `<h2 style="color:#1e293b;border-bottom:2px solid #e2e8f0;padding-bottom:4px;margin-top:20px;">Open Questions</h2>
       <ul style="padding-left:20px;">
         ${mom.openQuestions
           .map(
             (q) => `<li style="margin-bottom:6px;"><strong>${escapeHtml(q.question)}</strong> (${escapeHtml(q.raisedBy)})${
               q.context ? ` — ${escapeHtml(q.context)}` : ''
             }</li>`
           )
           .join('')}
       </ul>`
    : '';

  return `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;color:#0f172a;line-height:1.55;max-width:900px;">
    <div style="background:#1e1b4b;color:#ffffff;padding:20px 24px;border-radius:8px;margin-bottom:16px;">
      <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.2px;color:#a5b4fc;">Minutes of Meeting</div>
      <h1 style="margin:4px 0 8px;font-size:22px;color:#ffffff;">${escapeHtml(mom.title)}</h1>
      <div style="font-size:13px;color:#e0e7ff;">
        <strong>Date:</strong> ${escapeHtml(mom.dateLabel)} at ${escapeHtml(mom.timeLabel)} &nbsp;|&nbsp;
        <strong>Duration:</strong> ${escapeHtml(mom.durationLabel)} &nbsp;|&nbsp;
        <strong>Platform:</strong> ${escapeHtml(mom.platform)}
      </div>
      <div style="font-size:13px;color:#e0e7ff;margin-top:4px;">
        <strong>Attendees:</strong> ${escapeHtml(mom.attendees.join(', ') || 'Not specified')}
      </div>
      <div style="font-size:13px;color:#e0e7ff;margin-top:4px;">
        <strong>Agenda:</strong> ${escapeHtml(mom.agenda)}
      </div>
    </div>

    <h2 style="color:#1e293b;border-bottom:2px solid #e2e8f0;padding-bottom:4px;">Executive Summary</h2>
    <p style="color:#1e293b;">${escapeHtml(mom.executiveSummary)}</p>

    ${takeawaysHtml}
    <h2 style="color:#1e293b;border-bottom:2px solid #e2e8f0;padding-bottom:4px;margin-top:20px;">Detailed Discussion</h2>
    ${topicsHtml}
    ${decisionsHtml}
    ${actionsHtml}
    ${risksHtml}
    ${questionsHtml}
    ${
      mom.nextMeetingNotes
        ? `<h2 style="color:#1e293b;border-bottom:2px solid #e2e8f0;padding-bottom:4px;margin-top:20px;">Next Steps</h2>
           <p>${escapeHtml(mom.nextMeetingNotes)}</p>`
        : ''
    }
    ${
      includeFullDraft && mom.fullDraft && mom.fullDraft.entries.length > 0
        ? `<h2 style="color:#1e293b;border-bottom:2px solid #e2e8f0;padding-bottom:4px;margin-top:24px;">Appendix: Complete Full Meeting Draft (${mom.fullDraft.totalWords} words)</h2>
           <p style="font-size:12px;color:#475569;margin-bottom:10px;">${escapeHtml(mom.fullDraft.summaryNote)}</p>
           <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:12px;font-size:12.5px;">
             ${mom.fullDraft.entries
               .map(
                 (e) =>
                   `<div style="margin-bottom:6px;"><span style="color:#4f46e5;font-family:monospace;">[${escapeHtml(e.timestamp)}]</span> <strong>${escapeHtml(e.speaker)}:</strong> ${escapeHtml(e.content)}</div>`
               )
               .join('')}
           </div>`
        : ''
    }
  </div>`;
}

export function momToStandaloneHtml(mom: MomDocument, includeFullDraft = true): string {
  const body = momToClipboardRichHtml(mom, includeFullDraft);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MOM — ${escapeHtml(mom.title)}</title>
  <style>
    body {
      margin: 0;
      padding: 32px 20px;
      background: #f1f5f9;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .sheet {
      max-width: 920px;
      margin: 0 auto;
      background: #ffffff;
      padding: 36px;
      border-radius: 12px;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.08);
    }
    @media print {
      body { background: #ffffff; padding: 0; }
      .sheet { box-shadow: none; padding: 0; max-width: 100%; }
      table, div { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <main class="sheet">
    ${body}
  </main>
</body>
</html>`;
}

function makeDocxTable(headers: string[], rows: string[][], headerFill = 'EEF2FF'): Table {
  const borderStyle = {
    style: BorderStyle.SINGLE,
    size: 4,
    color: 'CBD5E1'
  };
  const borders = {
    top: borderStyle,
    bottom: borderStyle,
    left: borderStyle,
    right: borderStyle,
    insideHorizontal: borderStyle,
    insideVertical: borderStyle
  };

  const headerRow = new TableRow({
    tableHeader: true,
    children: headers.map(
      (h) =>
        new TableCell({
          shading: { fill: headerFill, type: ShadingType.CLEAR },
          children: [
            new Paragraph({
              children: [new TextRun({ text: h, bold: true, size: 20, color: '0F172A' })]
            })
          ]
        })
    )
  });

  const bodyRows = rows.map(
    (cells) =>
      new TableRow({
        children: cells.map(
          (cellText) =>
            new TableCell({
              children: [
                new Paragraph({
                  children: [new TextRun({ text: cellText || '—', size: 20, color: '1E293B' })]
                })
              ]
            })
        )
      })
  );

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders,
    rows: [headerRow, ...bodyRows]
  });
}

export async function momToDocxBlob(mom: MomDocument, includeFullDraft = true): Promise<Blob> {
  const children: Array<Paragraph | Table> = [];

  children.push(
    new Paragraph({
      alignment: AlignmentType.LEFT,
      children: [
        new TextRun({
          text: 'MINUTES OF MEETING',
          bold: true,
          size: 20,
          color: '4F46E5'
        })
      ],
      spacing: { after: 80 }
    }),
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun({ text: mom.title, bold: true, size: 36, color: '0F172A' })],
      spacing: { after: 160 }
    }),
    new Paragraph({
      children: [
        new TextRun({ text: 'Date & Time: ', bold: true, size: 20 }),
        new TextRun({ text: `${mom.dateLabel} at ${mom.timeLabel}   |   `, size: 20 }),
        new TextRun({ text: 'Duration: ', bold: true, size: 20 }),
        new TextRun({ text: `${mom.durationLabel}   |   `, size: 20 }),
        new TextRun({ text: 'Platform: ', bold: true, size: 20 }),
        new TextRun({ text: mom.platform, size: 20 })
      ],
      spacing: { after: 80 }
    }),
    new Paragraph({
      children: [
        new TextRun({ text: 'Attendees: ', bold: true, size: 20 }),
        new TextRun({ text: mom.attendees.join(', ') || 'Not specified', size: 20 })
      ],
      spacing: { after: 80 }
    }),
    new Paragraph({
      children: [
        new TextRun({ text: 'Agenda: ', bold: true, size: 20 }),
        new TextRun({ text: mom.agenda, size: 20 })
      ],
      spacing: { after: 240 }
    })
  );

  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      children: [new TextRun({ text: 'Executive Summary', bold: true, size: 26, color: '1E1B4B' })],
      spacing: { before: 160, after: 100 }
    }),
    new Paragraph({
      children: [new TextRun({ text: mom.executiveSummary, size: 22 })],
      spacing: { after: 200 }
    })
  );

  if (mom.keyTakeaways.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [new TextRun({ text: 'Key Takeaways', bold: true, size: 26, color: '1E1B4B' })],
        spacing: { before: 160, after: 100 }
      })
    );
    for (const item of mom.keyTakeaways) {
      children.push(
        new Paragraph({
          bullet: { level: 0 },
          children: [new TextRun({ text: item, size: 21 })],
          spacing: { after: 60 }
        })
      );
    }
  }

  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      children: [
        new TextRun({ text: 'Detailed Discussion Breakdown', bold: true, size: 26, color: '1E1B4B' })
      ],
      spacing: { before: 220, after: 120 }
    })
  );

  mom.topics.forEach((topic, idx) => {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        children: [
          new TextRun({
            text: `${idx + 1}. ${topic.title} (${topic.timeRange})`,
            bold: true,
            size: 23,
            color: '312E81'
          })
        ],
        spacing: { before: 140, after: 80 }
      })
    );
    if (topic.summary) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: topic.summary, italics: true, size: 20, color: '475569' })],
          spacing: { after: 80 }
        })
      );
    }
    for (const pt of topic.detailedPoints) {
      children.push(
        new Paragraph({
          bullet: { level: 0 },
          children: [new TextRun({ text: pt, size: 20 })],
          spacing: { after: 50 }
        })
      );
    }
  });

  if (mom.decisions.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [new TextRun({ text: 'Key Decisions', bold: true, size: 26, color: '1E1B4B' })],
        spacing: { before: 220, after: 120 }
      }),
      makeDocxTable(
        ['Decision', 'Rationale', 'Owner', 'Time'],
        mom.decisions.map((d) => [d.decision, d.rationale, d.owner, d.timestamp]),
        'EEF2FF'
      )
    );
  }

  if (mom.actionItems.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [new TextRun({ text: 'Action Items', bold: true, size: 26, color: '1E1B4B' })],
        spacing: { before: 220, after: 120 }
      }),
      makeDocxTable(
        ['Status', 'Task', 'Owner', 'Due Date', 'Priority'],
        mom.actionItems.map((a) => [a.status, a.task, a.owner, a.dueDate, a.priority]),
        'ECFDF5'
      )
    );
  }

  if (mom.risksAndBlockers.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [new TextRun({ text: 'Risks & Blockers', bold: true, size: 26, color: '1E1B4B' })],
        spacing: { before: 220, after: 120 }
      }),
      makeDocxTable(
        ['Issue', 'Impact', 'Mitigation', 'Owner'],
        mom.risksAndBlockers.map((r) => [r.issue, r.impact, r.mitigation, r.owner]),
        'FFF1F2'
      )
    );
  }

  if (mom.openQuestions.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [
          new TextRun({ text: 'Open Questions & Parking Lot', bold: true, size: 26, color: '1E1B4B' })
        ],
        spacing: { before: 220, after: 100 }
      })
    );
    for (const q of mom.openQuestions) {
      children.push(
        new Paragraph({
          bullet: { level: 0 },
          children: [
            new TextRun({ text: q.question, bold: true, size: 20 }),
            new TextRun({
              text: ` (${q.raisedBy}${q.context ? ` — ${q.context}` : ''})`,
              size: 20
            })
          ],
          spacing: { after: 60 }
        })
      );
    }
  }

  if (mom.nextMeetingNotes) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [new TextRun({ text: 'Next Steps', bold: true, size: 26, color: '1E1B4B' })],
        spacing: { before: 220, after: 100 }
      }),
      new Paragraph({
        children: [new TextRun({ text: mom.nextMeetingNotes, size: 21 })]
      })
    );
  }

  if (includeFullDraft && mom.fullDraft && mom.fullDraft.entries.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [
          new TextRun({
            text: `Appendix: Complete Full Meeting Draft (${mom.fullDraft.totalWords} words)`,
            bold: true,
            size: 26,
            color: '1E1B4B'
          })
        ],
        spacing: { before: 260, after: 100 }
      })
    );
    for (const entry of mom.fullDraft.entries) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({ text: `[${entry.timestamp}] `, bold: true, size: 19, color: '4F46E5' }),
            new TextRun({ text: `${entry.speaker}: `, bold: true, size: 19, color: '0F172A' }),
            new TextRun({ text: entry.content, size: 19, color: '1E293B' })
          ],
          spacing: { after: 60 }
        })
      );
    }
  }

  const doc = new Document({
    sections: [
      {
        children
      }
    ]
  });

  return await Packer.toBlob(doc);
}

export function triggerDownload(content: Blob | string, filename: string, mimeType = 'text/plain'): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyRichMomToClipboard(
  mom: MomDocument,
  includeFullDraft = true
): Promise<void> {
  const html = momToClipboardRichHtml(mom, includeFullDraft);
  const text = momToMarkdown(mom, includeFullDraft);

  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  ) {
    try {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' })
      });
      await navigator.clipboard.write([item]);
      return;
    } catch {
      // Fallback to plain text clipboard write
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  throw new Error('Clipboard API is unavailable in this browser context.');
}

export function exportSessionBackupJson(session: MeetingSession): string {
  return JSON.stringify(session, null, 2);
}
