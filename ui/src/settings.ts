/**
 * Per-user Voice Mode preferences.
 *
 * These lived in kandev's `userSettings.voiceMode` while Voice Mode was a
 * core feature. They now live in the plugin's own per-user storage
 * (`host.storage`, scope "instance"), which is authenticated and scoped to
 * the calling user exactly the same way, so two people on one install still
 * keep separate engines and languages.
 *
 * A single module-level cache backs every surface (each composer action, the
 * settings page, the keybinding handler) so they cannot disagree, and a
 * `host.storage.subscribe` feed keeps a second tab in step.
 */
import { host, maybeHost, type PluginStorageEntry } from "./host";

export const SETTINGS_KEY = "voice-mode";
const SETTINGS_SCOPE = "instance" as const;
// The instance scope still needs a path segment: kandev validates :scopeId
// against ^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$, so an empty string is a 400.
export const SETTINGS_SCOPE_ID = "global";

export type VoiceEngine = "auto" | "webSpeech" | "whisperWeb" | "whisperServer";
export type VoiceActivationMode = "hold" | "toggle";
export type WhisperWebModelSize = "tiny" | "base" | "small";

export const REALTIME_VOICES = [
  "alloy", "ash", "ballad", "cedar", "coral", "echo", "marin", "sage", "shimmer", "verse",
] as const;
export type RealtimeVoice = (typeof REALTIME_VOICES)[number];

export const REALTIME_MODELS = ["default", "gpt-realtime-2.1-mini", "gpt-realtime-2.1"] as const;
export type RealtimeModel = (typeof REALTIME_MODELS)[number];

export const IDLE_TIMEOUTS = ["45s", "5m", "30m", "never"] as const;
export type IdleTimeout = (typeof IDLE_TIMEOUTS)[number];
export const IDLE_TIMEOUT_MS: Record<IdleTimeout, number | undefined> = {
  "45s": 45_000,
  "5m": 5 * 60_000,
  "30m": 30 * 60_000,
  never: undefined,
};

export const KEEP_READY = ["1m", "5m", "10m", "30m"] as const;
export type KeepReady = (typeof KEEP_READY)[number];
export const KEEP_READY_MS: Record<KeepReady, number> = {
  "1m": 60_000,
  "5m": 5 * 60_000,
  "10m": 10 * 60_000,
  "30m": 30 * 60_000,
};

export const DRAFT_MODEL = "gpt-live-transcribe";
export type CallModel = RealtimeModel | typeof DRAFT_MODEL;

export type VoiceMode = "device" | "cloud" | "agent";

export const LIVE_SPEEDS = ["faster", "balanced", "accurate"] as const;
export type LiveSpeed = (typeof LIVE_SPEEDS)[number];
/** OpenAI's delay levels: less waiting gives earlier but less certain words. */
export const LIVE_DELAY: Record<LiveSpeed, string> = {
  faster: "minimal",
  balanced: "medium",
  accurate: "xhigh",
};

export type VoiceSettings = {
  deviceEnabled: boolean;
  cloudEnabled: boolean;
  agentEnabled: boolean;
  deviceFollowsTasks: boolean;
  cloudFollowsTasks: boolean;
  agentFollowsTasks: boolean;
  cloudEngine: "live" | "recorded";
  toolbar: "separate" | "combined";
  trackCosts: boolean;
  enabled: boolean;
  showDictationButton: boolean;
  engine: VoiceEngine;
  /** Device dictation: BCP-47 tag, or "auto" to follow the browser locale. */
  language: string;
  /** Cloud dictation: ISO 639-1 codes. Empty lets the provider detect. */
  cloudLanguages: string[];
  deviceMode: VoiceActivationMode;
  cloudMode: VoiceActivationMode;
  agentMode: VoiceActivationMode;
  /** Submit when the user stops or releases. */
  deviceAutoSend: boolean;
  cloudAutoSend: boolean;
  liveSpeed: LiveSpeed;
  /** Names and acronyms cloud dictation should expect. */
  vocabulary: string[];
  sendPhrase: string;
  voiceCommands: boolean;
  sounds: boolean;
  whisperWebModel: WhisperWebModelSize;
  cloudIdleTimeout: IdleTimeout;
  /** Whether live dictation stays connected after use, and for how long. */
  cloudStayConnected: boolean;
  cloudKeepReady: KeepReady;
  agentIdleTimeout: IdleTimeout;
  spokenReplies: boolean;
  coordinatorVoice: RealtimeVoice;
  realtimeModel: RealtimeModel;
};

export const DEFAULT_SETTINGS: VoiceSettings = {
  deviceEnabled: true,
  cloudEnabled: false,
  agentEnabled: true,
  deviceFollowsTasks: true,
  cloudFollowsTasks: true,
  agentFollowsTasks: true,
  cloudEngine: "live",
  toolbar: "separate",
  trackCosts: true,
  enabled: true,
  showDictationButton: true,
  engine: "auto",
  language: "auto",
  cloudLanguages: [],
  deviceMode: "toggle",
  cloudMode: "toggle",
  agentMode: "toggle",
  deviceAutoSend: false,
  cloudAutoSend: false,
  liveSpeed: "balanced",
  vocabulary: ["Kandev", "QA", "PR", "CI"],
  sendPhrase: "",
  voiceCommands: true,
  sounds: true,
  whisperWebModel: "base",
  cloudIdleTimeout: "45s",
  cloudStayConnected: true,
  cloudKeepReady: "10m",
  agentIdleTimeout: "45s",
  spokenReplies: true,
  coordinatorVoice: "marin",
  realtimeModel: "default",
};

const ENGINES: VoiceEngine[] = ["auto", "webSpeech", "whisperWeb", "whisperServer"];
const MODES: VoiceActivationMode[] = ["hold", "toggle"];
const MODEL_SIZES: WhisperWebModelSize[] = ["tiny", "base", "small"];

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function list(value: unknown, fallback: string[], max: number): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const items = value.filter((item): item is string => typeof item === "string")
    .map((item) => item.replace(/[<>\r\n]/g, " ").trim().slice(0, 80))
    .filter(Boolean);
  return [...new Set(items)].slice(0, max);
}

/**
 * Normalizes whatever is in storage into a complete VoiceSettings. Storage is
 * schemaless JSON that an older or newer plugin version may have written, so
 * every field is validated rather than trusted.
 */
export function normalizeSettings(raw: unknown): VoiceSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS };
  const value = raw as Partial<Record<keyof VoiceSettings | "draftBeforeSending" | "mode" | "autoSend" | "idleTimeout", unknown>>;
  const legacyLive = value.draftBeforeSending === true;
  const legacyRecorded = value.engine === "whisperServer";
  const flag = (key: keyof VoiceSettings, fallback: boolean) =>
    typeof value[key] === "boolean" ? value[key] : fallback;
  const cloudEngine = pick(value.cloudEngine, ["live", "recorded"], legacyLive || !legacyRecorded ? "live" : "recorded");
  // These were shared until 0.11. Carry each one only into the modes that
  // obeyed it, so nobody's live dictation suddenly starts sending itself.
  const legacyMode = pick(value.mode, MODES, "toggle");
  const legacyAutoSend = value.autoSend === true;
  const recorded = cloudEngine === "recorded";
  const legacyIdle = pick(value.idleTimeout, IDLE_TIMEOUTS, "45s");
  return {
    deviceEnabled: flag("deviceEnabled", !legacyRecorded),
    cloudEnabled: flag("cloudEnabled", legacyLive || legacyRecorded),
    agentEnabled: flag("agentEnabled", !legacyLive),
    deviceFollowsTasks: flag("deviceFollowsTasks", true),
    cloudFollowsTasks: flag("cloudFollowsTasks", true),
    agentFollowsTasks: flag("agentFollowsTasks", true),
    cloudEngine,
    toolbar: pick(value.toolbar, ["separate", "combined"], "separate"),
    trackCosts: flag("trackCosts", DEFAULT_SETTINGS.trackCosts),
    enabled: typeof value.enabled === "boolean" ? value.enabled : DEFAULT_SETTINGS.enabled,
    showDictationButton: typeof value.showDictationButton === "boolean"
      ? value.showDictationButton
      : DEFAULT_SETTINGS.showDictationButton,
    engine: pick(legacyRecorded ? "auto" : value.engine, ENGINES, DEFAULT_SETTINGS.engine),
    language:
      typeof value.language === "string" && value.language.trim() !== ""
        ? value.language
        : DEFAULT_SETTINGS.language,
    cloudLanguages: list(value.cloudLanguages, [], 10).filter((code) => /^[a-z]{2,3}$/.test(code)),
    deviceMode: pick(value.deviceMode, MODES, legacyMode),
    cloudMode: pick(value.cloudMode, MODES, recorded ? legacyMode : "toggle"),
    agentMode: pick(value.agentMode, MODES, "toggle"),
    deviceAutoSend: flag("deviceAutoSend", legacyAutoSend),
    cloudAutoSend: flag("cloudAutoSend", recorded && legacyAutoSend),
    liveSpeed: pick(value.liveSpeed, LIVE_SPEEDS, DEFAULT_SETTINGS.liveSpeed),
    vocabulary: list(value.vocabulary, DEFAULT_SETTINGS.vocabulary, 100),
    sendPhrase: typeof value.sendPhrase === "string" ? value.sendPhrase.trim().slice(0, 80) : "",
    voiceCommands: flag("voiceCommands", true),
    sounds: flag("sounds", true),
    whisperWebModel: pick(value.whisperWebModel, MODEL_SIZES, DEFAULT_SETTINGS.whisperWebModel),
    cloudStayConnected: flag("cloudStayConnected", DEFAULT_SETTINGS.cloudStayConnected),
    cloudKeepReady: pick(value.cloudKeepReady, KEEP_READY, DEFAULT_SETTINGS.cloudKeepReady),
    cloudIdleTimeout: pick(value.cloudIdleTimeout, IDLE_TIMEOUTS, legacyIdle),
    agentIdleTimeout: pick(value.agentIdleTimeout, IDLE_TIMEOUTS, legacyIdle),
    spokenReplies: typeof value.spokenReplies === "boolean" ? value.spokenReplies : DEFAULT_SETTINGS.spokenReplies,
    coordinatorVoice: pick(value.coordinatorVoice, REALTIME_VOICES, DEFAULT_SETTINGS.coordinatorVoice),
    realtimeModel: pick(value.realtimeModel, REALTIME_MODELS, DEFAULT_SETTINGS.realtimeModel),
  };
}

type Listener = () => void;

let cached: VoiceSettings = { ...DEFAULT_SETTINGS };
let loaded = false;
let loading: Promise<VoiceSettings> | null = null;
let unsubscribeRemote: (() => void) | null = null;
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function apply(next: VoiceSettings): void {
  cached = next;
  loaded = true;
  emit();
}

/** Current value. Returns defaults until the first load resolves. */
export function getSettings(): VoiceSettings {
  return cached;
}

export function isLoaded(): boolean {
  return loaded;
}

export function subscribeSettings(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Loads once per bundle lifetime; concurrent callers share the same request. */
export function loadSettings(): Promise<VoiceSettings> {
  if (loaded) return Promise.resolve(cached);
  if (loading) return loading;
  loading = host()
    .storage.get(SETTINGS_SCOPE, SETTINGS_SCOPE_ID, SETTINGS_KEY)
    .then((entry: PluginStorageEntry | undefined) => {
      apply(normalizeSettings(entry?.value));
      return cached;
    })
    .catch((error: unknown) => {
      // A storage read failure must not disable dictation: fall back to
      // defaults and let the next save try again.
      console.warn("[kandev-plugin-voice] could not read saved settings:", error);
      // Usage tracking stays off, because the person may have turned it off.
      apply({ ...DEFAULT_SETTINGS, trackCosts: false });
      return cached;
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/**
 * Applies a partial change optimistically, then persists. A rejected write
 * rolls the cache back so the UI never claims a preference that did not save.
 */
export async function updateSettings(patch: Partial<VoiceSettings>): Promise<void> {
  const previous = cached;
  const next = normalizeSettings({ ...cached, ...patch });
  apply(next);
  try {
    await host().storage.set(SETTINGS_SCOPE, SETTINGS_SCOPE_ID, SETTINGS_KEY, next);
  } catch (error) {
    apply(previous);
    throw error;
  }
}

/** Mirrors writes made from another tab or device into this bundle's cache. */
export function startSettingsSync(): void {
  if (unsubscribeRemote) return;
  unsubscribeRemote = host().storage.subscribe(
    { scope: SETTINGS_SCOPE, scopeId: SETTINGS_SCOPE_ID, key: SETTINGS_KEY },
    (change) => {
      if (change.deleted) {
        apply({ ...DEFAULT_SETTINGS });
        return;
      }
      apply(normalizeSettings(change.value));
    },
  );
}

/** Full teardown, so `destroy` followed by `initialize` starts clean. */
export function resetSettingsStore(): void {
  unsubscribeRemote?.();
  unsubscribeRemote = null;
  listeners.clear();
  cached = { ...DEFAULT_SETTINGS };
  loaded = false;
  loading = null;
  maybeHost();
}
