import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import { createEmptyMeeting, deleteMeeting, listMeetings, saveMeeting } from '../storage/db';

describe('MOM Maker App end-to-end UI workflows', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    const all = await listMeetings();
    for (const m of all) {
      await deleteMeeting(m.id);
    }
  });

  it('loads the 2h+ sample meeting, drafts a full MOM, and supports inline editing and status cycling', async () => {
    const user = userEvent.setup();
    render(<App />);

    const demoBtn = await screen.findByRole('button', { name: /Try Demo/i });
    await user.click(demoBtn);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          name: /Q1 Platform Scalability & Enterprise Rollout Sync/i
        })
      ).toBeInTheDocument();
    });

    expect(screen.getByText(/100% Full Coverage/i)).toBeInTheDocument();
    expect(screen.getByText(/Detailed Discussion Breakdown/i)).toBeInTheDocument();
    expect(screen.getByText(/Key Decisions/i)).toBeInTheDocument();
    expect(screen.getByText(/Action Items & Next Steps/i)).toBeInTheDocument();

    // Toggle Action Item status button (Pending -> In Progress)
    const pendingBtns = screen.getAllByRole('button', { name: /Pending/i });
    await user.click(pendingBtns[0]);
    expect(screen.getByRole('button', { name: /In Progress/i })).toBeInTheDocument();

    // Enter Edit mode and add an action item
    await user.click(screen.getByRole('button', { name: /Edit MOM/i }));
    await user.click(screen.getByRole('button', { name: /Add Action Item/i }));
    expect(screen.getByDisplayValue('New follow-up action item')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Done Editing/i }));
  });

  it('pastes raw transcript, renames speakers, adds live bookmark, and drafts MOM', async () => {
    const user = userEvent.setup();
    render(<App />);

    const titleInput = await screen.findByLabelText(/Meeting Title/i);
    await user.clear(titleInput);
    await user.type(titleInput, 'Client Launch Sync');

    // Add a live bookmark
    const bmInput = screen.getByPlaceholderText(/Tag a key point/i);
    await user.type(bmInput, 'Confirm API SLA is 99.95%');
    await user.click(screen.getByRole('button', { name: /^Add$/i }));
    expect(screen.getByText(/Confirm API SLA is 99.95%/i)).toBeInTheDocument();

    // Switch to Audio & Transcript tab and paste transcript
    await user.click(screen.getByRole('button', { name: /Audio & Transcript/i }));
    const rawBox = screen.getByLabelText(/Paste or edit meeting transcript/i);
    await user.click(rawBox);
    await user.paste(
      '[00:01:00] Speaker: Agreed to ship v2 on Monday. Action item: Bob will prepare release notes by Friday.'
    );

    // Switch to Timeline View & rename Speaker -> Alice
    await user.click(screen.getByRole('button', { name: /Timeline View/i }));
    const renameInput = screen.getByPlaceholderText(/Rename speaker to/i);
    await user.type(renameInput, 'Alice');
    await user.click(screen.getByRole('button', { name: /Rename All/i }));
    expect(screen.getAllByText('Alice').length).toBeGreaterThanOrEqual(2);

    // Draft Professional MOM
    await user.click(screen.getByRole('button', { name: /Draft Professional MOM/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Client Launch Sync/i })).toBeInTheDocument();
    });
    expect(screen.getAllByText(/Agreed to ship v2 on Monday/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Confirm API SLA is 99.95%/i).length).toBeGreaterThanOrEqual(2);
  });

  it('warns immediately when Start Listening gets a screen share without audio track', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getDisplayMedia: vi.fn(async () => ({
          getAudioTracks: () => [],
          getVideoTracks: () => [{ kind: 'video', stop: vi.fn() }],
          getTracks: () => [{ kind: 'video', stop: vi.fn() }]
        })),
        getUserMedia: vi.fn()
      }
    });

    render(<App />);
    const startBtn = await screen.findByRole('button', { name: /Start Listening/i });
    await user.click(startBtn);

    await waitFor(() => {
      expect(screen.getByText(/Meeting Audio Not Shared:/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Retry with Audio/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Continue Mic Only/i })).toBeInTheDocument();
  });

  it('recovers interrupted meetings from IndexedDB and configures Settings modal', async () => {
    const interrupted = createEmptyMeeting({
      title: 'Interrupted Teams Sync',
      status: 'recording',
      durationSec: 1850
    });
    await saveMeeting(interrupted);

    const user = userEvent.setup();
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/Interrupted meeting recovered:/i)).toBeInTheDocument();
    });
    expect(screen.getAllByText(/Interrupted Teams Sync/i).length).toBeGreaterThanOrEqual(1);

    // Open Settings and test Offline connection
    await user.click(screen.getByRole('button', { name: /AI Settings/i }));
    const providerSelect = screen.getByLabelText(/^AI Provider$/i);
    await user.selectOptions(providerSelect, 'offline');
    await user.click(screen.getByRole('button', { name: /Test Connection/i }));
    await waitFor(() => {
      expect(screen.getByText(/Offline Heuristic Engine is ready/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Save Settings/i }));
    expect(screen.getByText(/Offline Heuristic Mode/i)).toBeInTheDocument();
  });

  it('records a live Teams meeting, transcribes saved segments via AI provider, and drafts MOM on Stop', async () => {
    const user = userEvent.setup();

    class FakeTrack {
      kind: 'audio' | 'video';
      label: string;
      constructor(kind: 'audio' | 'video', label: string) {
        this.kind = kind;
        this.label = label;
      }
      addEventListener = vi.fn();
      stop = vi.fn();
    }

    class FakeStream {
      private tracks: FakeTrack[];
      constructor(tracks: FakeTrack[]) {
        this.tracks = tracks;
      }
      getAudioTracks() {
        return this.tracks.filter((t) => t.kind === 'audio');
      }
      getVideoTracks() {
        return this.tracks.filter((t) => t.kind === 'video');
      }
      getTracks() {
        return this.tracks;
      }
    }

    class FakeRecorder {
      static isTypeSupported = vi.fn(() => true);
      state: 'inactive' | 'recording' = 'inactive';
      mimeType = 'audio/webm;codecs=opus';
      ondataavailable: ((ev: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        this.ondataavailable?.({
          data: new Blob(['live-meeting-audio'], { type: this.mimeType })
        } as BlobEvent);
        this.onstop?.();
      }
    }

    class FakeAudioCtx {
      state: AudioContextState = 'running';
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn() }));
      createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn() }));
      createAnalyser = vi.fn(() => ({
        fftSize: 512,
        getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0.08)
      }));
      createMediaStreamDestination = vi.fn(() => ({
        stream: new FakeStream([new FakeTrack('audio', 'Mixed')])
      }));
    }

    vi.stubGlobal('MediaStream', FakeStream);
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('AudioContext', FakeAudioCtx);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getDisplayMedia: vi.fn(async () =>
          new FakeStream([new FakeTrack('video', 'Teams'), new FakeTrack('audio', 'Teams Audio')])
        ),
        getUserMedia: vi.fn(async () => new FakeStream([new FakeTrack('audio', 'Mic')]))
      }
    });

    const fetchMock = vi
      .fn()
      // 1. Gemini STT call for recorded segment
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: '[00:10] Priya: We agreed to launch the MOM Maker platform today.'
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200 }
        )
      )
      // 2. Gemini LLM call for MOM synthesis
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        executiveSummary: 'Team aligned on immediate MOM Maker launch.',
                        keyTakeaways: ['Immediate launch approved'],
                        topics: [
                          {
                            title: 'Launch Readiness',
                            timeRange: '00:00:00 – 00:01:00',
                            summary: 'Confirmed launch readiness.',
                            detailedPoints: ['Agreed to launch the MOM Maker platform today'],
                            speakers: ['Priya']
                          }
                        ],
                        decisions: [
                          {
                            decision: 'Launch MOM Maker today',
                            rationale: 'All tests passing',
                            owner: 'Priya',
                            timestamp: '00:00:10'
                          }
                        ],
                        actionItems: [
                          {
                            task: 'Monitor GitHub Pages deployment',
                            owner: 'Priya',
                            dueDate: 'Today',
                            priority: 'High',
                            context: 'Release rollout',
                            timestamp: '00:00:10'
                          }
                        ],
                        risksAndBlockers: [],
                        openQuestions: [],
                        nextMeetingNotes: 'Follow up tomorrow.'
                      })
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200 }
        )
      );

    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    // Switch AI Provider to Gemini and enter Gemini API key in Settings
    await user.click(screen.getByRole('button', { name: /AI Settings/i }));
    await user.selectOptions(screen.getByLabelText(/^AI Provider$/i), 'gemini');
    await user.type(screen.getByLabelText(/Gemini API Key/i), 'AIza-live-key');
    await user.click(screen.getByRole('button', { name: /Save Settings/i }));

    // Start live listening
    await user.click(screen.getByRole('button', { name: /Start Listening/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Stop & Create MOM/i })).toBeInTheDocument();
    });

    // Pause, Resume, then Stop & Create MOM
    await user.click(screen.getByRole('button', { name: /^Pause$/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Resume$/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Stop & Create MOM/i }));

    await waitFor(() => {
      expect(screen.getByText(/Team aligned on immediate MOM Maker launch/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Launch MOM Maker today/i)).toBeInTheDocument();
    expect(screen.getByText(/Monitor GitHub Pages deployment/i)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /Complete Full Draft/i })).toBeInTheDocument();
    expect(
      screen.getByText(/We agreed to launch the MOM Maker platform today/i)
    ).toBeInTheDocument();

    vi.unstubAllGlobals();
  });

  it('captures every word out-of-the-box with Local In-Browser Whisper (zero API key) and displays Full Draft + MOM', async () => {
    const user = userEvent.setup();
    const { __setLocalWhisperLoaderForTest } = await import('../services/localWhisper');
    const { encodeMonoWavBlob } = await import('../utils/audio');

    __setLocalWhisperLoaderForTest(async () => async () => ({
      chunks: [
        { timestamp: [0, 2], text: 'Yes, confirm budget is 4500 dollars.' },
        { timestamp: [3, 5], text: 'Action item: Priya will share revised deck by Monday.' }
      ]
    }));

    const wavBlob = encodeMonoWavBlob(new Float32Array(16000).fill(0.15), 16000);

    class FakeTrack {
      kind: 'audio' | 'video';
      label: string;
      constructor(kind: 'audio' | 'video', label: string) {
        this.kind = kind;
        this.label = label;
      }
      addEventListener = vi.fn();
      stop = vi.fn();
    }

    class FakeStream {
      private tracks: FakeTrack[];
      constructor(tracks: FakeTrack[]) {
        this.tracks = tracks;
      }
      getAudioTracks() {
        return this.tracks.filter((t) => t.kind === 'audio');
      }
      getVideoTracks() {
        return this.tracks.filter((t) => t.kind === 'video');
      }
      getTracks() {
        return this.tracks;
      }
    }

    class FakeRecorder {
      static isTypeSupported = vi.fn(() => true);
      state: 'inactive' | 'recording' = 'inactive';
      mimeType = 'audio/wav';
      ondataavailable: ((ev: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        this.ondataavailable?.({ data: wavBlob } as BlobEvent);
        this.onstop?.();
      }
    }

    class FakeAudioCtx {
      state: AudioContextState = 'running';
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn() }));
      createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn() }));
      createAnalyser = vi.fn(() => ({
        fftSize: 512,
        getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0.1)
      }));
      createMediaStreamDestination = vi.fn(() => ({
        stream: new FakeStream([new FakeTrack('audio', 'Mixed')])
      }));
    }

    vi.stubGlobal('MediaStream', FakeStream);
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('AudioContext', FakeAudioCtx);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getDisplayMedia: vi.fn(async () =>
          new FakeStream([new FakeTrack('video', 'Meet'), new FakeTrack('audio', 'Meet Tab Audio')])
        ),
        getUserMedia: vi.fn(async () => new FakeStream([new FakeTrack('audio', 'Mic')]))
      }
    });

    render(<App />);
    expect(screen.getByText(/Local Whisper AI \(Free\)/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Start Listening/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Stop & Create MOM/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Stop & Create MOM/i }));

    await waitFor(() => {
      expect(screen.getByRole('region', { name: /Complete Full Draft/i })).toBeInTheDocument();
    });

    expect(screen.getAllByText(/Yes, confirm budget is 4500 dollars/i).length).toBeGreaterThanOrEqual(
      1
    );
    expect(
      screen.getAllByText(/Priya will share revised deck by Monday/i).length
    ).toBeGreaterThanOrEqual(1);

    // Switch view tab to Full Complete Draft Only
    await user.click(screen.getByRole('button', { name: /Full Complete Draft/i }));
    expect(screen.queryByRole('heading', { name: /Executive Summary/i })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: /Complete Full Draft/i })).toBeInTheDocument();

    __setLocalWhisperLoaderForTest(null);
    vi.unstubAllGlobals();
  });
});
