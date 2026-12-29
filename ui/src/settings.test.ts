import { beforeEach, describe, expect, it } from "vitest";
import { installFakeHost, type FakeHost } from "./test-host";
import {
  DEFAULT_SETTINGS,
  getSettings,
  loadSettings,
  normalizeSettings,
  resetSettingsStore,
  SETTINGS_KEY,
  SETTINGS_SCOPE_ID,
  startSettingsSync,
  subscribeSettings,
  updateSettings,
} from "./settings";

let host: FakeHost;

beforeEach(() => {
  resetSettingsStore();
  host = installFakeHost();
});

describe("normalizeSettings", () => {
  it("returns the defaults for anything that is not an object", () => {
    for (const input of [undefined, null, 42, "engine", []]) {
      expect(normalizeSettings(input)).toEqual(DEFAULT_SETTINGS);
    }
  });

  it("keeps recognised values and replaces the rest", () => {
    expect(
      normalizeSettings({
        enabled: false,
        engine: "whisperWeb",
        language: "pt-PT",
        mode: "hold",
        autoSend: true,
        whisperWebModel: "small",
        coordinatorVoice: "cedar",
        realtimeModel: "gpt-realtime-2.1",
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      enabled: false,
      showDictationButton: true,
      engine: "whisperWeb",
      language: "pt-PT",
      deviceMode: "hold",
      deviceAutoSend: true,
      whisperWebModel: "small",
      spokenReplies: true,
      coordinatorVoice: "cedar",
      realtimeModel: "gpt-realtime-2.1",
    });
  });

  it("tracks usage unless it was turned off", () => {
    expect(normalizeSettings({}).trackCosts).toBe(true);
    expect(normalizeSettings({ trackCosts: false }).trackCosts).toBe(false);
  });

  it("rejects a value an older or malicious writer could have left behind", () => {
    const result = normalizeSettings({
      engine: "sendEverythingToMyServer",
      mode: "record-forever",
      whisperWebModel: "gigantic",
      language: "   ",
      enabled: "yes",
      autoSend: 1,
      coordinatorVoice: "nova",
      idleTimeout: "infinite",
      realtimeModel: "unknown",
    });
    expect(result).toEqual(DEFAULT_SETTINGS);
  });
});

describe("settings saved before every mode had its own", () => {
  it("carries shared recording settings into recorded cloud dictation", () => {
    expect(normalizeSettings({
      cloudEnabled: true, cloudEngine: "recorded", mode: "hold", autoSend: true, idleTimeout: "5m",
    })).toMatchObject({
      deviceMode: "hold", cloudMode: "hold", deviceAutoSend: true, cloudAutoSend: true,
      cloudIdleTimeout: "5m", agentIdleTimeout: "5m",
    });
  });

  it("does not make live dictation or conversations obey settings they ignored", () => {
    expect(normalizeSettings({ cloudEngine: "live", mode: "hold", autoSend: true })).toMatchObject({
      cloudMode: "toggle", cloudAutoSend: false, agentMode: "toggle",
    });
  });

  it("prefers the new values once they are saved", () => {
    expect(normalizeSettings({ mode: "hold", autoSend: true, deviceMode: "toggle", deviceAutoSend: false }))
      .toMatchObject({ deviceMode: "toggle", deviceAutoSend: false });
  });

  it("cleans up vocabulary and language lists", () => {
    const result = normalizeSettings({ vocabulary: [" QA ", "QA", "", 7, "PR"], cloudLanguages: ["pt", "pt-PT", "en"] });
    expect(result.vocabulary).toEqual(["QA", "PR"]);
    expect(result.cloudLanguages).toEqual(["pt", "en"]);
  });
});

describe("loadSettings", () => {
  it("falls back to defaults when nothing has been saved", async () => {
    await expect(loadSettings()).resolves.toEqual(DEFAULT_SETTINGS);
  });

  it("reads a saved value once and shares it with concurrent callers", async () => {
    host.storage.values.set(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`, { engine: "whisperWeb" });

    const [a, b] = await Promise.all([loadSettings(), loadSettings()]);

    expect(a.engine).toBe("whisperWeb");
    expect(a.coordinatorVoice).toBe("marin");
    expect(a.realtimeModel).toBe("default");
    expect(b).toEqual(a);
    expect(host.storage.get).toHaveBeenCalledTimes(1);
  });

  it("keeps dictation working, without tracking usage, when storage is unreadable", async () => {
    host.storage.get.mockRejectedValueOnce(new Error("offline"));

    await expect(loadSettings()).resolves.toEqual({ ...DEFAULT_SETTINGS, trackCosts: false });
  });
});

describe("updateSettings", () => {
  it("persists the selected coordinator voice in the per-user settings", async () => {
    await updateSettings({ coordinatorVoice: "coral" });
    resetSettingsStore();
    await expect(loadSettings()).resolves.toMatchObject({ coordinatorVoice: "coral" });
  });

  it("persists an explicit OpenAI Realtime model separately from dictation", async () => {
    await updateSettings({ engine: "webSpeech", realtimeModel: "gpt-realtime-2.1" });
    resetSettingsStore();
    await expect(loadSettings()).resolves.toMatchObject({
      engine: "webSpeech", realtimeModel: "gpt-realtime-2.1",
    });
  });

  it("applies optimistically, persists, and notifies subscribers", async () => {
    const seen: boolean[] = [];
    subscribeSettings(() => seen.push(getSettings().cloudAutoSend));

    await updateSettings({ cloudAutoSend: true });

    expect(getSettings().cloudAutoSend).toBe(true);
    expect(seen).toContain(true);
    expect(host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`)).toMatchObject({ cloudAutoSend: true });
  });

  it("rolls the cache back when the write fails, so the UI never shows an unsaved value", async () => {
    host.storage.set.mockRejectedValueOnce(new Error("conflict"));

    await expect(updateSettings({ engine: "whisperServer" })).rejects.toThrow("conflict");
    expect(getSettings().engine).toBe(DEFAULT_SETTINGS.engine);
  });

  it("refuses to persist an out-of-range value", async () => {
    await updateSettings({ engine: "nonsense" as never });

    expect(getSettings().engine).toBe(DEFAULT_SETTINGS.engine);
  });
});

describe("startSettingsSync", () => {
  it("adopts a write made in another tab", async () => {
    await loadSettings();
    startSettingsSync();

    host.storage.emit({ key: SETTINGS_KEY, value: { language: "de-DE" } });

    expect(getSettings().language).toBe("de-DE");
  });

  it("returns to defaults when the entry is deleted elsewhere", async () => {
    await updateSettings({ language: "de-DE" });
    startSettingsSync();

    host.storage.emit({ key: SETTINGS_KEY, deleted: true });

    expect(getSettings().language).toBe(DEFAULT_SETTINGS.language);
  });

  it("subscribes only once even if initialize runs again", () => {
    startSettingsSync();
    startSettingsSync();

    expect(host.storage.subscribe).toHaveBeenCalledTimes(1);
  });
});

describe("resetSettingsStore", () => {
  it("drops the cache and the remote subscription so a re-enable starts clean", async () => {
    await updateSettings({ language: "de-DE" });
    startSettingsSync();

    resetSettingsStore();

    expect(getSettings()).toEqual(DEFAULT_SETTINGS);
    // A change delivered after teardown must not resurrect the old cache.
    host.storage.emit({ key: SETTINGS_KEY, value: { language: "fr-FR" } });
    expect(getSettings()).toEqual(DEFAULT_SETTINGS);
  });
});


it("migrates the old live draft toggle and recorded server engine", () => {
  expect(normalizeSettings({ draftBeforeSending: true })).toMatchObject({
    deviceEnabled: true, cloudEnabled: true, cloudEngine: "live", agentEnabled: false,
  });
  expect(normalizeSettings({ engine: "whisperServer" })).toMatchObject({
    engine: "auto", deviceEnabled: false, cloudEnabled: true, cloudEngine: "recorded", agentEnabled: true,
  });
});
