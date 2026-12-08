import type {
  AudioSegmentRecord,
  MeetingSession,
  MomTemplateId,
  ProviderSettings
} from '../types/mom';
import { createId } from '../utils/time';

const DB_NAME = 'mom_maker_studio_db';
const DB_VERSION = 1;
const STORE_MEETINGS = 'meetings';
const STORE_SEGMENTS = 'segments';

const SETTINGS_STORAGE_KEY = 'mom_maker_settings_v1';
const SESSION_KEYS_STORAGE_KEY = 'mom_maker_session_keys_v1';

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  primaryProvider: 'local-whisper',
  useSeparateProviders: false,
  sttProvider: 'local-whisper',
  llmProvider: 'offline',
  localWhisperModel: 'Xenova/whisper-base.en',
  geminiApiKey: '',
  geminiModel: 'gemini-2.5-flash',
  geminiSttModel: 'gemini-2.5-flash',
  openaiApiKey: '',
  openaiModel: 'gpt-4o-mini',
  openaiSttModel: 'whisper-1',
  groqApiKey: '',
  groqModel: 'llama-3.3-70b-versatile',
  groqSttModel: 'whisper-large-v3-turbo',
  customBaseUrl: 'http://localhost:11434/v1',
  customApiKey: '',
  customModel: 'llama3.1',
  customSttModel: 'whisper-1',
  rememberKeysInBrowser: true,
  autoTranscribeLive: true,
  segmentIntervalSec: 30,
  skipSilentSegments: false,
  defaultTemplate: 'executive',
  language: 'auto'
};

export function createEmptyMeeting(overrides: Partial<MeetingSession> = {}): MeetingSession {
  const now = new Date().toISOString();
  return {
    id: createId('mtg'),
    title: 'Untitled Meeting',
    platform: 'Microsoft Teams',
    captureMode: 'meeting_and_mic',
    template: 'executive',
    attendeesText: '',
    agenda: '',
    status: 'idle',
    createdAt: now,
    updatedAt: now,
    durationSec: 0,
    segmentIntervalSec: 30,
    bookmarks: [],
    quickNotes: '',
    transcriptLines: [],
    rawTranscriptText: '',
    ...overrides
  };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser environment.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_MEETINGS)) {
        const store = db.createObjectStore(STORE_MEETINGS, { keyPath: 'id' });
        store.createIndex('by_updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SEGMENTS)) {
        const segStore = db.createObjectStore(STORE_SEGMENTS, { keyPath: 'id' });
        segStore.createIndex('by_meetingId', 'meetingId', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB.'));
  });
}

function runTx<T>(
  storeNames: string | string[],
  mode: IDBTransactionMode,
  executor: (tx: IDBTransaction) => Promise<T> | T
): Promise<T> {
  return openDatabase().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeNames, mode);
        let settled = false;

        Promise.resolve(executor(tx))
          .then((result) => {
            tx.oncomplete = () => {
              if (!settled) {
                settled = true;
                db.close();
                resolve(result);
              }
            };
            tx.onerror = () => {
              if (!settled) {
                settled = true;
                db.close();
                reject(tx.error ?? new Error('IndexedDB transaction failed.'));
              }
            };
            tx.onabort = () => {
              if (!settled) {
                settled = true;
                db.close();
                reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
              }
            };
          })
          .catch((err) => {
            if (!settled) {
              settled = true;
              try {
                tx.abort();
              } catch {
                // ignore abort errors
              }
              db.close();
              reject(err);
            }
          });
      })
  );
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request error'));
  });
}

export async function saveMeeting(meeting: MeetingSession): Promise<MeetingSession> {
  const updated: MeetingSession = {
    ...meeting,
    updatedAt: new Date().toISOString()
  };
  await runTx(STORE_MEETINGS, 'readwrite', async (tx) => {
    await requestToPromise(tx.objectStore(STORE_MEETINGS).put(updated));
  });
  return updated;
}

export async function getMeeting(meetingId: string): Promise<MeetingSession | undefined> {
  return runTx(STORE_MEETINGS, 'readonly', async (tx) => {
    return await requestToPromise(tx.objectStore(STORE_MEETINGS).get(meetingId));
  });
}

export async function listMeetings(): Promise<MeetingSession[]> {
  return runTx(STORE_MEETINGS, 'readonly', async (tx) => {
    const all = (await requestToPromise(
      tx.objectStore(STORE_MEETINGS).getAll()
    )) as MeetingSession[];
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  });
}

export async function deleteMeeting(meetingId: string): Promise<void> {
  await runTx([STORE_MEETINGS, STORE_SEGMENTS], 'readwrite', async (tx) => {
    await requestToPromise(tx.objectStore(STORE_MEETINGS).delete(meetingId));
    const segStore = tx.objectStore(STORE_SEGMENTS);
    const index = segStore.index('by_meetingId');
    const keys = await requestToPromise(index.getAllKeys(meetingId));
    for (const key of keys) {
      await requestToPromise(segStore.delete(key));
    }
  });
}

export async function saveSegment(segment: AudioSegmentRecord): Promise<void> {
  await runTx(STORE_SEGMENTS, 'readwrite', async (tx) => {
    await requestToPromise(tx.objectStore(STORE_SEGMENTS).put(segment));
  });
}

export async function getSegmentsForMeeting(meetingId: string): Promise<AudioSegmentRecord[]> {
  return runTx(STORE_SEGMENTS, 'readonly', async (tx) => {
    const index = tx.objectStore(STORE_SEGMENTS).index('by_meetingId');
    const segments = (await requestToPromise(
      index.getAll(meetingId)
    )) as AudioSegmentRecord[];
    return segments.sort((a, b) => a.index - b.index);
  });
}

export async function updateSegment(
  segmentId: string,
  patch: Partial<AudioSegmentRecord>
): Promise<AudioSegmentRecord | undefined> {
  return runTx(STORE_SEGMENTS, 'readwrite', async (tx) => {
    const store = tx.objectStore(STORE_SEGMENTS);
    const existing = (await requestToPromise(store.get(segmentId))) as
      | AudioSegmentRecord
      | undefined;
    if (!existing) return undefined;
    const next: AudioSegmentRecord = { ...existing, ...patch };
    await requestToPromise(store.put(next));
    return next;
  });
}

export async function deleteSegmentsForMeeting(meetingId: string): Promise<void> {
  await runTx(STORE_SEGMENTS, 'readwrite', async (tx) => {
    const store = tx.objectStore(STORE_SEGMENTS);
    const keys = await requestToPromise(store.index('by_meetingId').getAllKeys(meetingId));
    for (const key of keys) {
      await requestToPromise(store.delete(key));
    }
  });
}

export async function findInterruptedMeetings(): Promise<MeetingSession[]> {
  const all = await listMeetings();
  return all.filter((m) => m.status === 'recording' || m.status === 'paused');
}

export function loadSettings(): ProviderSettings {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SETTINGS_STORAGE_KEY) : null;
    const parsed = raw ? (JSON.parse(raw) as Partial<ProviderSettings>) : {};
    const sessionRaw =
      typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(SESSION_KEYS_STORAGE_KEY) : null;
    const sessionKeys = sessionRaw ? (JSON.parse(sessionRaw) as Partial<ProviderSettings>) : {};

    const merged: ProviderSettings = {
      ...DEFAULT_PROVIDER_SETTINGS,
      ...parsed,
      ...sessionKeys
    };

    const validTemplates: MomTemplateId[] = [
      'executive',
      'engineering',
      'client',
      'project',
      'standup',
      'comprehensive'
    ];
    if (!validTemplates.includes(merged.defaultTemplate)) {
      merged.defaultTemplate = 'executive';
    }
    return merged;
  } catch {
    return { ...DEFAULT_PROVIDER_SETTINGS };
  }
}

export function saveSettings(settings: ProviderSettings): void {
  const keyFields = {
    geminiApiKey: settings.geminiApiKey,
    openaiApiKey: settings.openaiApiKey,
    groqApiKey: settings.groqApiKey,
    customApiKey: settings.customApiKey
  };

  if (typeof localStorage !== 'undefined') {
    const toPersist: ProviderSettings = settings.rememberKeysInBrowser
      ? settings
      : {
          ...settings,
          geminiApiKey: '',
          openaiApiKey: '',
          groqApiKey: '',
          customApiKey: ''
        };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(toPersist));
  }

  if (typeof sessionStorage !== 'undefined') {
    if (settings.rememberKeysInBrowser) {
      sessionStorage.removeItem(SESSION_KEYS_STORAGE_KEY);
    } else {
      sessionStorage.setItem(SESSION_KEYS_STORAGE_KEY, JSON.stringify(keyFields));
    }
  }
}

export function parseImportedSessionJson(jsonText: string): MeetingSession {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file. Could not parse meeting backup.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Backup JSON must contain a meeting object.');
  }

  const candidate = parsed as Partial<MeetingSession>;
  if (typeof candidate.title !== 'string' || !Array.isArray(candidate.transcriptLines)) {
    throw new Error('Backup JSON is missing required meeting fields (title, transcriptLines).');
  }

  return createEmptyMeeting({
    ...candidate,
    id: createId('mtg'),
    status: candidate.mom ? 'completed' : 'idle',
    createdAt: candidate.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
}
