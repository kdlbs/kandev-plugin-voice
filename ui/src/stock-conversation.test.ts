import { expect, it, vi } from "vitest";
import { stockConversationVoice } from "./stock-conversation";

it("submits once, then polls the exact receipt and never retries the send", async () => {
  vi.useFakeTimers();
  try {
    const invoke = vi.fn().mockResolvedValueOnce({ status: "submitted", requestId: "receipt" })
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValueOnce({ status: "completed", sessionId: "session", turnId: "turn", text: "Done" });
    const actions = stockConversationVoice(invoke, "task", "session");
    const reply = actions.ask("Check status", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(reply).resolves.toMatchObject({ status: "completed", text: "Done" });
    expect(invoke.mock.calls.map(([key, input]) => [key, input])).toEqual([
      ["voice.send", { taskId: "task", sessionId: "session", body: { text: "Check status" } }],
      ["voice.reply", { taskId: "task", sessionId: "session", body: { requestId: "receipt" } }],
      ["voice.reply", { taskId: "task", sessionId: "session", body: { requestId: "receipt" } }],
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("rejects denied access before capturing microphone input", async () => {
  const invoke = vi.fn().mockRejectedValueOnce(new Error("denied"));
  const actions = stockConversationVoice(invoke, "task", "session");
  await expect(actions.checkAvailable?.(new AbortController().signal)).resolves.toBe(false);
  expect(invoke.mock.calls.map(([key]) => key)).toEqual(["voice.reply"]);
});

it("discards replies from a different session", async () => {
  const invoke = vi.fn().mockResolvedValueOnce({ status: "submitted", requestId: "receipt" })
    .mockResolvedValueOnce({ status: "completed", sessionId: "other", turnId: "turn", text: "No" });
  await expect(stockConversationVoice(invoke, "task", "session").ask("Check", new AbortController().signal))
    .resolves.toEqual({ status: "unavailable" });
});

it("reads stock scoped activity without sending a native prompt and fails closed if unavailable", async () => {
  const invoke = vi.fn().mockResolvedValueOnce({ state: "working" })
    .mockRejectedValueOnce(new Error("read failed"));
  const signal = new AbortController().signal;
  const actions = stockConversationVoice(invoke, "task", "session");
  await expect(actions.getActivity?.(signal)).resolves.toEqual({ state: "working" });
  await expect(actions.getActivity?.(signal)).resolves.toBeUndefined();
  expect(invoke.mock.calls.map(([key]) => key)).toEqual(["voice.activity", "voice.activity"]);
});

it("only advertises interrupt after the scoped stock preflight and forwards the current voice lifetime", async () => {
  const invoke = vi.fn().mockResolvedValueOnce({ status: "no-reply" });
  const nativeInterrupt = vi.fn().mockResolvedValue({ status: "cancelled" });
  const actions = stockConversationVoice(invoke, "task", "session", nativeInterrupt);
  const signal = new AbortController().signal;
  await expect(actions.checkAvailable?.(signal)).resolves.toEqual({ interrupt: true });
  await expect(actions.interrupt?.(signal)).resolves.toEqual({ status: "cancelled" });
  expect(nativeInterrupt).toHaveBeenCalledExactlyOnceWith(signal);
  expect(invoke.mock.calls.map(([key]) => key)).toEqual(["voice.reply"]);
});

it("keeps a stock host without a native interrupt capability working", async () => {
  const invoke = vi.fn().mockResolvedValueOnce({ status: "no-reply" });
  const actions = stockConversationVoice(invoke, "task", "session");
  await expect(actions.checkAvailable?.(new AbortController().signal)).resolves.toBe(true);
  expect(actions.interrupt).toBeUndefined();
});
