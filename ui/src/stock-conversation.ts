import type { NativeVoiceActions, PluginConversationVoiceActivity, PluginHostApi } from "./host";

const POLL_MS = 1_000;
const REPLY_TIMEOUT_MS = 10 * 60_000;

function waitForPoll(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, POLL_MS);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}

type Reply = {
  status?: string;
  sessionId?: string;
  turnId?: string;
  text?: string;
};

export function stockConversationVoice(
  invoke: NonNullable<PluginHostApi["api"]["invokeAction"]>,
  taskId: string,
  sessionId: string,
  interrupt?: NativeVoiceActions["interrupt"],
): NativeVoiceActions {
  const scope = { taskId, sessionId };
  return {
    async checkAvailable(signal) {
      try {
        const result = await invoke<Reply>("voice.reply", { ...scope, body: {} }, { signal });
        if (signal.aborted || result?.status !== "no-reply") return false;
        return interrupt ? { interrupt: true } : true;
      } catch {
        return false;
      }
    },
    interrupt,
    async getActivity(signal) {
      try {
        const result = await invoke<PluginConversationVoiceActivity>(
          "voice.activity", { ...scope, body: {} }, { signal },
        );
        if (!signal.aborted && (result?.state === "working" || result?.state === "waiting" || result?.state === "idle")) {
          return { state: result.state };
        }
      } catch {
        // A failed status read must not become a native prompt.
      }
    },
    async ask(text, lifetime) {
      if (lifetime.aborted) return { status: "unavailable" };
      const signal = AbortSignal.any([lifetime, AbortSignal.timeout(REPLY_TIMEOUT_MS)]);
      try {
        const sent = await invoke<{ status?: string; requestId?: string }>(
          "voice.send", { ...scope, body: { text } }, { signal },
        );
        if (sent?.status !== "submitted" || !sent.requestId) return { status: "unavailable" };

        while (!signal.aborted) {
          const reply = await invoke<Reply>(
            "voice.reply", { ...scope, body: { requestId: sent.requestId } }, { signal },
          );
          if (signal.aborted) return { status: "unavailable" };
          if (reply?.status === "no-reply") return { status: "no-reply" };
          if (reply?.status === "completed" && reply.sessionId === sessionId && reply.turnId && typeof reply.text === "string") {
            return { status: "completed", sessionId, turnId: reply.turnId, text: reply.text };
          }
          if (reply?.status !== "pending") return { status: "unavailable" };
          await waitForPoll(signal);
        }
      } catch {
        // Sending may have succeeded even if the request failed locally. Never retry it.
      }
      return { status: "unavailable" };
    },
  };
}
