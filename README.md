# MOM Maker — Ultimate Minutes of Meeting Studio

Capture multi-hour virtual meetings from **Microsoft Teams, Google Meet, Zoom, Webex**, and other meeting apps in real time, capture **every single spoken word**, build a **complete full verbatim draft first**, and synthesize a polished executive **Minutes of Meeting (MOM)** covering **every point**.

## Key Capabilities

- **Dual-Channel High-Clarity Capture (`Meeting Audio + Mic`)**: Mixes remote participants' audio (`getDisplayMedia`) with your microphone (`getUserMedia`) through a Web Audio `DynamicsCompressorNode` into 128 kbps Opus chunks with 2.5s boundary overlap so quiet voices and mid-sentence transitions are never lost.
- **Zero-Key Full Audio Transcription Out-of-the-Box (`Local In-Browser Whisper AI`)**: Transcribes the actual mixed Teams/Google Meet + Mic audio right inside your browser using ONNX Whisper (`@huggingface/transformers`), cached locally after first load — zero API key required.
- **Two-Stage Draft -> MOM Pipeline**:
  - **Stage 1 (Complete Full Draft)**: Compiles 100% of every spoken word, speaker, timestamp, live bookmark, and scratchpad note into a searchable verbatim draft.
  - **Stage 2 (Executive MOM)**: Runs hierarchical Map-Reduce + automated coverage verification directly over the Full Draft so zero mid-meeting points, numbers, decisions, actions, risks, or questions are omitted.
- **Multi-Provider Cloud Support**: Optional **Google Gemini** (verbatim court-grade STT + 1M context), **OpenAI** (Whisper / GPT-4o Transcribe + GPT), **Groq** (`whisper-large-v3-turbo` + Llama 3.3 70B), **Custom OpenAI-Compatible** (Ollama / OpenRouter), or **Offline Text-Only Mode**.
- **Built for Multi-Hour Meetings**: Stores rolling 30-second audio segments incrementally in **IndexedDB** with automatic **Interrupted Session Recovery**.
- **6 Professional MOM Templates & Rich Exports**: Copy Rich Text (Teams/Outlook/Gmail/Word), Word (`.docx`), Print / Save PDF, Standalone HTML (`.html`), Markdown (`.md`), and full Session Backup (`.json`), with toggleable **Complete Full Draft Appendix**.

## Capturing Audio from Virtual Meetings

1. Click **Start Listening** in **Capture & Listen**.
2. In your browser sharing prompt:
   - **Google Meet / Teams Web / Zoom Web**: Select the **Browser Tab** running your meeting and toggle **Share tab audio** ON.
   - **Microsoft Teams Desktop / Zoom Desktop / Webex**: Select **Entire Screen** and check **Share system audio** ON.
3. Watch every word stream into the **Live Verbatim Feed**, then click **Stop & Create MOM** to finalize the **Complete Full Draft** and **Executive MOM**.

## Local Development & Verification

```bash
npm install
npm run dev       # Start Vite dev server
npm run typecheck # Run TypeScript compiler checks
npm test          # Run Vitest unit & integration suite
npm run build     # Build production static bundle into docs/
npm run verify    # Typecheck + Tests + Production Build (updates docs/)
```

## Deployment

Every push to `main` deploys directly from the [`docs/`](./docs) folder via **GitHub Pages**. Run `npm run verify` before committing and pushing so tests, typechecks, and the latest `docs/` production bundle stay in sync.
