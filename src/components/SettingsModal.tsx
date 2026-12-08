import { useState } from 'react';
import { CheckCircle2, Eye, EyeOff, PlugZap, X, XCircle } from 'lucide-react';
import type { MomTemplateId, ProviderId, ProviderSettings } from '../types/mom';
import { MOM_TEMPLATES } from '../services/momEngine';
import { testProviderConnection } from '../services/providers';
import { LOCAL_WHISPER_MODELS } from '../services/localWhisper';

interface SettingsModalProps {
  isOpen: boolean;
  settings: ProviderSettings;
  onSave: (next: ProviderSettings) => void;
  onClose: () => void;
}

const PROVIDERS: Array<{ id: ProviderId; label: string; hint: string }> = [
  {
    id: 'local-whisper',
    label: 'Local In-Browser Whisper AI (Free, No API Key — Recommended)',
    hint: 'Runs Whisper ONNX right inside your browser on mixed Teams/Meet + Mic audio — captures every word without API keys.'
  },
  {
    id: 'gemini',
    label: 'Google Gemini (Cloud Audio + 1M Context MOM)',
    hint: 'Supports native verbatim audio transcription + huge 1M context for multi-hour MOM drafting.'
  },
  {
    id: 'openai',
    label: 'OpenAI (Whisper + GPT)',
    hint: 'Uses Whisper / GPT-4o Transcribe for speech and GPT-4o / GPT-4o-mini for MOM synthesis.'
  },
  {
    id: 'groq',
    label: 'Groq (Ultra-Fast Whisper + Llama)',
    hint: 'High-speed Whisper-large-v3-turbo transcription + Llama 3.3 70B drafting.'
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible (Ollama / OpenRouter)',
    hint: 'Point to any local or proxy OpenAI-compatible /v1 endpoint.'
  },
  {
    id: 'offline',
    label: 'Offline Text-Only Heuristic Mode (No Audio AI)',
    hint: 'Extracts topics, decisions, action items, risks, and questions locally from pasted/live-caption transcripts.'
  }
];

export function SettingsModal({ isOpen, settings, onSave, onClose }: SettingsModalProps) {
  const [draft, setDraft] = useState<ProviderSettings>(settings);
  const [showKeys, setShowKeys] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs: number;
  } | null>(null);

  if (!isOpen) return null;

  const activeProviderToEdit = draft.useSeparateProviders
    ? draft.llmProvider
    : draft.primaryProvider;

  const handleTest = async (provider?: ProviderId) => {
    setTesting(true);
    setTestResult(null);
    const res = await testProviderConnection(draft, provider);
    setTestResult(res);
    setTesting(false);
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="modal-card">
        <div className="modal-header">
          <div>
            <h2 style={{ margin: 0, fontSize: '18px' }}>AI Engine &amp; Capture Settings</h2>
            <p style={{ margin: '3px 0 0', fontSize: '12px', color: 'var(--text-muted)' }}>
              API keys stay strictly in your browser and connect directly to your chosen AI
              provider.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="Close settings"
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Primary Provider */}
          <div className="field">
            <label htmlFor="primary-provider">AI Provider</label>
            <select
              id="primary-provider"
              className="select"
              value={draft.primaryProvider}
              onChange={(e) => {
                const next = e.target.value as ProviderId;
                setDraft({
                  ...draft,
                  primaryProvider: next,
                  sttProvider: draft.useSeparateProviders ? draft.sttProvider : next,
                  llmProvider: draft.useSeparateProviders ? draft.llmProvider : next
                });
                setTestResult(null);
              }}
            >
              {PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              {PROVIDERS.find((p) => p.id === draft.primaryProvider)?.hint}
            </span>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' }}>
            <input
              type="checkbox"
              checked={draft.useSeparateProviders}
              onChange={(e) =>
                setDraft({ ...draft, useSeparateProviders: e.target.checked })
              }
            />
            Configure separate Speech-to-Text (STT) and MOM Writer (LLM) providers
          </label>

          {draft.useSeparateProviders && (
            <div className="grid-2">
              <div className="field">
                <label htmlFor="stt-provider">Audio Transcription (STT)</label>
                <select
                  id="stt-provider"
                  className="select"
                  value={draft.sttProvider}
                  onChange={(e) =>
                    setDraft({ ...draft, sttProvider: e.target.value as ProviderId })
                  }
                >
                  {PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="llm-provider">MOM Synthesizer (LLM)</label>
                <select
                  id="llm-provider"
                  className="select"
                  value={draft.llmProvider}
                  onChange={(e) =>
                    setDraft({ ...draft, llmProvider: e.target.value as ProviderId })
                  }
                >
                  {PROVIDERS.filter((p) => p.id !== 'local-whisper').map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {(draft.primaryProvider === 'local-whisper' ||
            (draft.useSeparateProviders && draft.sttProvider === 'local-whisper')) && (
            <div className="card" style={{ padding: '14px' }}>
              <div className="card-title" style={{ fontSize: '14px' }}>
                Local In-Browser Whisper Configuration (Free)
              </div>
              <div className="field">
                <label htmlFor="local-whisper-model">Whisper Model Quality</label>
                <select
                  id="local-whisper-model"
                  className="select"
                  value={draft.localWhisperModel}
                  onChange={(e) =>
                    setDraft({ ...draft, localWhisperModel: e.target.value })
                  }
                >
                  {LOCAL_WHISPER_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <span style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                  Downloads once on your first meeting and caches locally in your browser so
                  every word of Teams/Meet + Mic audio is transcribed privately without API keys.
                </span>
              </div>
            </div>
          )}

          {/* Provider-specific credential blocks */}
          {(draft.primaryProvider === 'gemini' ||
            (draft.useSeparateProviders &&
              (draft.sttProvider === 'gemini' || draft.llmProvider === 'gemini'))) && (
            <div className="card" style={{ padding: '14px' }}>
              <div className="card-title" style={{ fontSize: '14px' }}>
                Google Gemini Configuration
              </div>
              <div className="grid-2">
                <div className="field" style={{ gridColumn: '1 / -1' }}>
                  <label htmlFor="gemini-key">Gemini API Key</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      id="gemini-key"
                      type={showKeys ? 'text' : 'password'}
                      className="input"
                      placeholder="AIza..."
                      value={draft.geminiApiKey}
                      onChange={(e) => setDraft({ ...draft, geminiApiKey: e.target.value })}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setShowKeys((s) => !s)}
                      aria-label="Toggle API key visibility"
                    >
                      {showKeys ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="gemini-stt-model">Audio Transcription Model</label>
                  <input
                    id="gemini-stt-model"
                    type="text"
                    className="input"
                    value={draft.geminiSttModel}
                    onChange={(e) => setDraft({ ...draft, geminiSttModel: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="gemini-model">MOM Synthesis Model</label>
                  <input
                    id="gemini-model"
                    type="text"
                    className="input"
                    value={draft.geminiModel}
                    onChange={(e) => setDraft({ ...draft, geminiModel: e.target.value })}
                  />
                </div>
              </div>
            </div>
          )}

          {(draft.primaryProvider === 'openai' ||
            (draft.useSeparateProviders &&
              (draft.sttProvider === 'openai' || draft.llmProvider === 'openai'))) && (
            <div className="card" style={{ padding: '14px' }}>
              <div className="card-title" style={{ fontSize: '14px' }}>
                OpenAI Configuration
              </div>
              <div className="grid-2">
                <div className="field" style={{ gridColumn: '1 / -1' }}>
                  <label htmlFor="openai-key">OpenAI API Key</label>
                  <input
                    id="openai-key"
                    type={showKeys ? 'text' : 'password'}
                    className="input"
                    placeholder="sk-..."
                    value={draft.openaiApiKey}
                    onChange={(e) => setDraft({ ...draft, openaiApiKey: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="openai-stt-model">STT Model</label>
                  <input
                    id="openai-stt-model"
                    type="text"
                    className="input"
                    value={draft.openaiSttModel}
                    onChange={(e) => setDraft({ ...draft, openaiSttModel: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="openai-model">LLM Model</label>
                  <input
                    id="openai-model"
                    type="text"
                    className="input"
                    value={draft.openaiModel}
                    onChange={(e) => setDraft({ ...draft, openaiModel: e.target.value })}
                  />
                </div>
              </div>
            </div>
          )}

          {(draft.primaryProvider === 'groq' ||
            (draft.useSeparateProviders &&
              (draft.sttProvider === 'groq' || draft.llmProvider === 'groq'))) && (
            <div className="card" style={{ padding: '14px' }}>
              <div className="card-title" style={{ fontSize: '14px' }}>
                Groq Configuration
              </div>
              <div className="grid-2">
                <div className="field" style={{ gridColumn: '1 / -1' }}>
                  <label htmlFor="groq-key">Groq API Key</label>
                  <input
                    id="groq-key"
                    type={showKeys ? 'text' : 'password'}
                    className="input"
                    placeholder="gsk_..."
                    value={draft.groqApiKey}
                    onChange={(e) => setDraft({ ...draft, groqApiKey: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="groq-stt-model">STT Model</label>
                  <input
                    id="groq-stt-model"
                    type="text"
                    className="input"
                    value={draft.groqSttModel}
                    onChange={(e) => setDraft({ ...draft, groqSttModel: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="groq-model">LLM Model</label>
                  <input
                    id="groq-model"
                    type="text"
                    className="input"
                    value={draft.groqModel}
                    onChange={(e) => setDraft({ ...draft, groqModel: e.target.value })}
                  />
                </div>
              </div>
            </div>
          )}

          {(draft.primaryProvider === 'custom' ||
            (draft.useSeparateProviders &&
              (draft.sttProvider === 'custom' || draft.llmProvider === 'custom'))) && (
            <div className="card" style={{ padding: '14px' }}>
              <div className="card-title" style={{ fontSize: '14px' }}>
                Custom OpenAI-Compatible Endpoint
              </div>
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="custom-base-url">Base URL (with /v1)</label>
                  <input
                    id="custom-base-url"
                    type="text"
                    className="input"
                    value={draft.customBaseUrl}
                    onChange={(e) => setDraft({ ...draft, customBaseUrl: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="custom-key">API Key (optional for local Ollama)</label>
                  <input
                    id="custom-key"
                    type={showKeys ? 'text' : 'password'}
                    className="input"
                    value={draft.customApiKey}
                    onChange={(e) => setDraft({ ...draft, customApiKey: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="custom-stt">STT Model</label>
                  <input
                    id="custom-stt"
                    type="text"
                    className="input"
                    value={draft.customSttModel}
                    onChange={(e) => setDraft({ ...draft, customSttModel: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="custom-llm">LLM Model</label>
                  <input
                    id="custom-llm"
                    type="text"
                    className="input"
                    value={draft.customModel}
                    onChange={(e) => setDraft({ ...draft, customModel: e.target.value })}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Pipeline & Recording Options */}
          <div className="grid-3">
            <div className="field">
              <label htmlFor="segment-interval">Audio Chunk Interval</label>
              <select
                id="segment-interval"
                className="select"
                value={draft.segmentIntervalSec}
                onChange={(e) =>
                  setDraft({ ...draft, segmentIntervalSec: Number(e.target.value) })
                }
              >
                <option value={15}>Every 15 seconds (Ultra-live)</option>
                <option value={30}>Every 30 seconds (Recommended)</option>
                <option value={60}>Every 1 minute</option>
                <option value={120}>Every 2 minutes</option>
                <option value={300}>Every 5 minutes (Max batching)</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="default-language">Meeting Language</label>
              <select
                id="default-language"
                className="select"
                value={draft.language}
                onChange={(e) => setDraft({ ...draft, language: e.target.value })}
              >
                <option value="auto">Auto-Detect</option>
                <option value="en">English</option>
                <option value="hi">Hindi</option>
                <option value="es">Spanish</option>
                <option value="fr">French</option>
                <option value="de">German</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="default-template">Default MOM Template</label>
              <select
                id="default-template"
                className="select"
                value={draft.defaultTemplate}
                onChange={(e) =>
                  setDraft({ ...draft, defaultTemplate: e.target.value as MomTemplateId })
                }
              >
                {(Object.keys(MOM_TEMPLATES) as MomTemplateId[]).map((tpl) => (
                  <option key={tpl} value={tpl}>
                    {MOM_TEMPLATES[tpl].label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '13px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input
                type="checkbox"
                checked={draft.autoTranscribeLive}
                onChange={(e) =>
                  setDraft({ ...draft, autoTranscribeLive: e.target.checked })
                }
              />
              Auto-transcribe completed audio chunks live during multi-hour meetings
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input
                type="checkbox"
                checked={draft.skipSilentSegments}
                onChange={(e) =>
                  setDraft({ ...draft, skipSilentSegments: e.target.checked })
                }
              />
              Skip pure-silence chunks automatically (prevents Whisper hallucinations &amp; saves
              credits)
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input
                type="checkbox"
                checked={draft.rememberKeysInBrowser}
                onChange={(e) =>
                  setDraft({ ...draft, rememberKeysInBrowser: e.target.checked })
                }
              />
              Remember API keys in this browser (uncheck to store keys only for current tab
              session)
            </label>
          </div>

          {testResult && (
            <div className={`alert ${testResult.ok ? 'alert-success' : 'alert-danger'}`}>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                {testResult.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
                <span>
                  {testResult.message} ({testResult.latencyMs}ms)
                </span>
              </div>
            </div>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '10px',
              paddingTop: '8px',
              borderTop: '1px solid var(--border-subtle)'
            }}
          >
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => handleTest(activeProviderToEdit)}
              disabled={testing}
            >
              <PlugZap size={15} /> {testing ? 'Testing Connection...' : 'Test Connection'}
            </button>

            <div style={{ display: 'flex', gap: '8px' }}>
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onSave(draft);
                  onClose();
                }}
              >
                Save Settings
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
