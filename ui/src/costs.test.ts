import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VoiceCosts, clipNano, realtimeNano } from "./costs";
import { resetSettingsStore, updateSettings, DRAFT_MODEL } from "./settings";
import { installFakeHost } from "./test-host";
import { summarize } from "./cost-history";

const usage = {
  input_token_details: {
    audio_tokens: 100,
    text_tokens: 300,
    cached_tokens: 150,
    cached_tokens_details: { audio_tokens: 50, text_tokens: 100 },
  },
  output_token_details: { audio_tokens: 200, text_tokens: 10 },
};

beforeEach(() => resetSettingsStore());
afterEach(() => vi.useRealTimers());

it("prices duration and cached, text and audio tokens without treating unknown prices as free", () => {
  expect(clipNano(DRAFT_MODEL, 60000)).toBe(17000000);
  expect(clipNano("whisper-1", 60000)).toBe(6000000);
  expect(clipNano("custom-server", 60000)).toBeNull();
  expect(clipNano("local-whisper", 60000)).toBe(0);
  expect(realtimeNano("gpt-realtime-2.1-mini", usage)).toBe(4665000);
  expect(realtimeNano("gpt-realtime-2.1", usage)).toBe(15500000);
  expect(realtimeNano("other", usage)).toBeNull();
});

it.each([
  ["audio_tokens", 300, 400],
  ["text_tokens", 60, 400],
  ["image_tokens", 80, 500],
] as const)("prices cached %s separately", (type, mini, full) => {
  const tokens = { [type]: 1 };
  const sample = {
    input_token_details: { ...tokens, cached_tokens: 1, cached_tokens_details: tokens },
    output_token_details: { text_tokens: 0 },
  };
  expect(realtimeNano("gpt-realtime-2.1-mini", sample)).toBe(mini);
  expect(realtimeNano("gpt-realtime-2.1", sample)).toBe(full);
});

it("waits for the saved choice, then saves scoped usage once, with no voice content", async () => {
  const host = installFakeHost();
  Object.assign(host.api, { supportsCostEstimates: true });
  const a = new VoiceCosts({ taskId: "a", sessionId: "s" });
  a.clip("browser", 20);
  await updateSettings({ trackCosts: false });
  a.clip("browser", 20);
  expect(host.fetchMock).not.toHaveBeenCalled();
  await updateSettings({ trackCosts: true });
  a.receive({ type: "session.created", session: { model: "gpt-realtime-2.1-mini" } });
  const response = { id: "resp_a", usage, output: "sensitive" };
  a.receive({ type: "response.done", response });
  a.receive({ type: "response.done", response });
  expect(host.fetchMock).toHaveBeenCalledTimes(1);
  expect(JSON.parse(host.fetchMock.mock.calls[0]![1].body)).toEqual({
    taskId: "a",
    sessionId: "s",
    id: "resp_a",
    model: "gpt-realtime-2.1-mini",
    durationMs: 0,
    nanoUsd: 4665000,
  });
});

it("closes a live audio segment at task switch, ignoring muted time", async () => {
  vi.useFakeTimers();
  const host = installFakeHost();
  Object.assign(host.api, { supportsCostEstimates: true });
  await updateSettings({ trackCosts: true });
  for (const taskId of ["a", "b"]) {
    const costs = new VoiceCosts({ taskId, sessionId: taskId });
    costs.streaming(true);
    vi.advanceTimersByTime(6000);
    costs.streaming(false);
    vi.advanceTimersByTime(30000);
    costs.streaming(false);
  }
  expect(host.fetchMock.mock.calls.map((c) => JSON.parse(c[1].body))).toEqual(
    ["a", "b"].map((taskId) => expect.objectContaining({ taskId, durationMs: 6000, nanoUsd: 1700000 })),
  );
});

it("claims task creation estimates after saving and groups history by model", async () => {
  const host = installFakeHost();
  Object.assign(host.api, { supportsCostEstimates: true });
  await updateSettings({ trackCosts: true });
  const costs = new VoiceCosts({}, true);
  costs.clip("whisper-1", 500);
  costs.created("new");
  await vi.waitFor(() => expect(host.fetchMock).toHaveBeenCalledTimes(2));
  const first = JSON.parse(host.fetchMock.mock.calls[0]![1].body);
  expect(first.taskId).toBeUndefined();
  expect(JSON.parse(host.fetchMock.mock.calls[1]![1].body)).toEqual({
    id: first.id,
    taskId: "new",
    attach: true,
  });
  const row = { ...first, events: 1, unpriced: 0 };
  expect(summarize([row, row])).toEqual([
    { model: "whisper-1", durationMs: 1000, events: 2, nanoUsd: 100000, unpriced: 0 },
  ]);
});
