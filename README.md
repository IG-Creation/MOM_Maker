# MOM Maker — Ultimate Minutes of Meeting Studio

Capture multi-hour virtual meetings from **Microsoft Teams, Google Meet, Zoom, Webex**, and other meeting apps in real time, transcribe accurately without crashing or hitting API limits, and draft comprehensive, executive-ready **Minutes of Meeting (MOM)** covering **every discussion point**.

## Key Capabilities

- **Dual-Channel Virtual Meeting Capture (`Meeting Audio + Mic`)**: Mixes remote participants' audio (`getDisplayMedia`) with your microphone (`getUserMedia`) via Web Audio API with live dual volume meters, mic mute toggle, and external share-stop protection.
- **Pre-Flight Audio & Silence Protection**: Immediately detects when "Share audio / Share system audio" was left unchecked and triggers a live silence watchdog if no signal arrives.
- **Built for Multi-Hour Meetings**: Rotates audio into bounded segments stored incrementally in **IndexedDB**, keeping RAM usage low and surviving browser refreshes/crashes with automatic **Interrupted Session Recovery**.
- **Multi-Provider AI + Offline Fallback**:
  - **Google Gemini** (native audio transcription + massive context MOM drafting)
  - **OpenAI** (Whisper + GPT)
  - **Groq** (`whisper-large-v3-turbo` + Llama 3.3 70B)
  - **Custom OpenAI-Compatible** (Ollama, OpenRouter, or self-hosted proxy)
  - **Offline Heuristic Mode** (zero API keys required for local transcript parsing and testing)
- **Zero Missed Points (Map-Reduce + Coverage Audit)**: Splits long multi-hour transcripts into chronological windows, extracts lossless per-segment ledgers, synthesizes a unified MOM, and runs an automated coverage audit so mid-meeting topics, decisions, action items, risks, and open questions are never skipped.
- **6 Professional MOM Templates**: Executive Corporate, Engineering & Architecture, Client & Stakeholder Call, Project Review / Kickoff, Operations / Team Sync, and Comprehensive Deep-Dive.
- **Rich Exports**: Copy Rich Text (for Teams/Outlook/Gmail/Word), Word (`.docx`), Print / Save PDF, Standalone HTML (`.html`), Markdown (`.md`), and full Session Backup (`.json`).

## Capturing Audio from Virtual Meetings

1. Click **Start Listening** in **Capture & Listen**.
2. In your browser sharing prompt:
   - **Google Meet / Teams Web / Zoom Web**: Select the **Browser Tab** running your meeting and toggle **Share tab audio** ON.
   - **Microsoft Teams Desktop / Zoom Desktop / Webex**: Select **Entire Screen** and check **Share system audio** ON.
3. Click **Stop & Create MOM** when your meeting finishes to transcribe any remaining chunks and generate your drafted MOM.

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
