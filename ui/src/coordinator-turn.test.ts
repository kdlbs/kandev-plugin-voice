import { describe, expect, it, vi } from "vitest";
import { CoordinatorVoiceTurn } from "./coordinator-turn";

const question = "Which task needs me first, and why?";
const nativeReply = "# Priority\n\n| Task | Why |\n| --- | --- |\n| A | Blocks the release |\n\n- Review today";
const tool = {
  type: "function_call",
  status: "completed",
  name: "ask_agent",
  call_id: "call-1",
  arguments: JSON.stringify({ question }),
};

function makeTurn(spokenReplies = true) {
  const callbacks = {
    ask: vi.fn(async (_question: string, _signal: AbortSignal) => ({
      status: "completed" as const, sessionId: "session-1", turnId: "turn-1", text: nativeReply,
    })),
    getActivity: vi.fn(() => ({ state: "working" as const, tools: [{ label: "Read logs", status: "running" as const }] })),
    interrupt: vi.fn<() => Promise<{ status: "cancelled" | "idle" | "unavailable" }>>(
      async () => ({ status: "cancelled" }),
    ),
    send: vi.fn(), listen: vi.fn(), stopListening: vi.fn(), beginNativeWait: vi.fn(), beginReply: vi.fn(), play: vi.fn(), interruptPlayback: vi.fn(), onCaption: vi.fn(),
  };
  const controller = new AbortController();
  return { callbacks, controller, turn: new CoordinatorVoiceTurn(callbacks, controller.signal, "coral", spokenReplies) };
}

async function ready(turn: CoordinatorVoiceTurn) {
  await turn.receive({ type: "session.created" });
  await turn.receive({ type: "session.updated" });
}

async function commit(turn: CoordinatorVoiceTurn, itemId = "audio-1") {
  await turn.receive({ type: "input_audio_buffer.committed", item_id: itemId });
}

async function query(turn: CoordinatorVoiceTurn, itemId = "audio-1", id = "query-1", retry = false) {
  await turn.receive({
    type: "response.created",
    response: { id, metadata: { purpose: "coordinator_voice_question", input_id: itemId, ...(retry && { retry: "1" }) } },
  });
}

async function done(turn: CoordinatorVoiceTurn, id: string, output?: object[], status = "completed") {
  await turn.receive({ type: "response.done", response: { id, output, status } });
}

async function play(turn: CoordinatorVoiceTurn, itemId = "audio-1", id = "reply-1") {
  await turn.receive({
    type: "response.created",
    response: { id, metadata: { purpose: "coordinator_voice_reply", input_id: itemId } },
  });
}

async function firstReply(turn: CoordinatorVoiceTurn) {
  await ready(turn);
  await commit(turn);
  await query(turn);
  await done(turn, "query-1", [tool]);
  await play(turn);
}

describe("coordinator voice conversations", () => {
  it("waits for OpenAI session setup and configures the selected voice and VAD controls", async () => {
    const { turn, callbacks } = makeTurn();
    await turn.receive({ type: "session.created" });
    expect(callbacks.send).toHaveBeenCalledWith(expect.objectContaining({
      type: "session.update",
      session: expect.objectContaining({
        type: "realtime", output_modalities: ["text"], tool_choice: "required",
        audio: {
          input: { turn_detection: { type: "server_vad", create_response: false, interrupt_response: true } },
          output: { voice: "coral" },
        },
        tools: expect.arrayContaining([
          expect.objectContaining({ type: "function", name: "ask_agent" }),
          expect.objectContaining({ type: "function", name: "answer_in_voice" }),
        ]),
        instructions: expect.stringContaining('tell the agent'),
      }),
    }));
    expect(callbacks.listen).not.toHaveBeenCalled();
    await turn.receive({ type: "session.updated" });
    expect(callbacks.listen).toHaveBeenCalledOnce();
  });

  it("requests one tagged extraction per committed utterance", async () => {
    const { turn, callbacks } = makeTurn();
    await ready(turn);
    await commit(turn);
    await commit(turn);
    expect(callbacks.stopListening).toHaveBeenCalledOnce();
    expect(callbacks.send).toHaveBeenCalledTimes(2);
    expect(callbacks.send).toHaveBeenLastCalledWith({
      type: "response.create",
      response: { metadata: { purpose: "coordinator_voice_question", input_id: "audio-1" } },
    });
    await done(turn, "older", [tool]);
    expect(callbacks.ask).not.toHaveBeenCalled();
  });

  it("requests a natural spoken rendering of the complete native reply", async () => {
    const { turn, callbacks, controller } = makeTurn();
    await ready(turn);
    await commit(turn);
    await query(turn);
    await done(turn, "query-1", [{ type: "message" }, tool]);
    await done(turn, "query-1", [tool]);
    expect(callbacks.ask).toHaveBeenCalledExactlyOnceWith(question, expect.any(AbortSignal));
    expect(callbacks.send).toHaveBeenCalledWith({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "call-1", output: nativeReply },
    });
    expect(callbacks.send).toHaveBeenLastCalledWith({
      type: "response.create",
      response: expect.objectContaining({
        output_modalities: ["audio"], tool_choice: "none",
        metadata: { purpose: "coordinator_voice_reply", input_id: "audio-1" },
        instructions: expect.stringContaining("tables"),
      }),
    });
    await play(turn, "older", "older");
    expect(callbacks.play).not.toHaveBeenCalled();
    await play(turn);
    expect(callbacks.play).toHaveBeenCalledOnce();
  });

  it("resumes after matching audio playout and forwards a fresh follow-up", async () => {
    const { turn, callbacks } = makeTurn();
    await firstReply(turn);
    await done(turn, "reply-1");
    expect(callbacks.listen).toHaveBeenCalledTimes(1);
    await turn.receive({ type: "output_audio_buffer.stopped", response_id: "older" });
    expect(callbacks.listen).toHaveBeenCalledTimes(1);
    await turn.receive({ type: "output_audio_buffer.stopped", response_id: "reply-1" });
    expect(callbacks.listen).toHaveBeenCalledTimes(2);

    const followUp = "What about the next task?";
    await commit(turn); // stale duplicate from the first turn
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-1", [tool]);
    await done(turn, "query-2", [{
      ...tool, call_id: "call-2", arguments: JSON.stringify({ question: followUp }),
    }]);
    expect(callbacks.ask.mock.calls.map(([text]) => text)).toEqual([question, followUp]);
    await play(turn, "audio-2", "reply-2");
    expect(callbacks.play).toHaveBeenCalledTimes(2);
  });

  it("queues a barge-in that commits before the interrupted response is cancelled", async () => {
    const { turn, callbacks } = makeTurn();
    await firstReply(turn);
    await turn.receive({ type: "input_audio_buffer.speech_started", item_id: "audio-2" });
    expect(callbacks.interruptPlayback).toHaveBeenCalledOnce();
    await commit(turn, "audio-2");
    expect(callbacks.stopListening).toHaveBeenCalledTimes(2);
    expect(callbacks.send.mock.lastCall?.[0].response.metadata.purpose).toBe("coordinator_voice_reply");
    await turn.receive({ type: "output_audio_buffer.cleared", response_id: "reply-1" });
    await done(turn, "reply-1", undefined, "cancelled");
    expect(callbacks.send).toHaveBeenLastCalledWith({
      type: "response.create",
      response: { metadata: { purpose: "coordinator_voice_question", input_id: "audio-2" } },
    });
    expect(callbacks.interruptPlayback).toHaveBeenCalledOnce();
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-2", [{ ...tool, call_id: "call-2" }]);
    expect(callbacks.ask).toHaveBeenCalledTimes(2);
  });

  it("resumes when the matching drain event arrives before generation completion", async () => {
    const { turn, callbacks } = makeTurn();
    await firstReply(turn);
    await turn.receive({ type: "output_audio_buffer.stopped", response_id: "reply-1" });
    expect(callbacks.listen).toHaveBeenCalledTimes(1);
    await done(turn, "reply-1");
    expect(callbacks.listen).toHaveBeenCalledTimes(2);
  });

  it("returns to listening if playback was cancelled without a committed input", async () => {
    const { turn, callbacks } = makeTurn();
    await firstReply(turn);
    await turn.receive({ type: "input_audio_buffer.speech_started", item_id: "audio-1" });
    expect(callbacks.interruptPlayback).not.toHaveBeenCalled();
    await done(turn, "reply-1", undefined, "cancelled");
    expect(callbacks.interruptPlayback).toHaveBeenCalledOnce();
    expect(callbacks.listen).toHaveBeenCalledTimes(2);
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-2", [{ ...tool, call_id: "call-2" }]);
    expect(callbacks.ask).toHaveBeenCalledTimes(2);
  });

  it("reopens for speech after a committed sound contains no intelligible wording", async () => {
    const { turn, callbacks } = makeTurn();
    await ready(turn);
    await commit(turn);
    await query(turn);
    await done(turn, "query-1", [{ ...tool, arguments: JSON.stringify({ question: "" }) }]);
    expect(callbacks.ask).not.toHaveBeenCalled();
    expect(callbacks.listen).toHaveBeenCalledTimes(2);
    expect(callbacks.play).not.toHaveBeenCalled();
  });

  it("drops a late native reply after the voice connection stops", async () => {
    const { turn, callbacks, controller } = makeTurn();
    await ready(turn);
    await commit(turn);
    await query(turn);
    const pending = done(turn, "query-1", [tool]);
    controller.abort();
    await pending;
    expect(callbacks.send).toHaveBeenCalledTimes(2);
    expect(callbacks.play).not.toHaveBeenCalled();
  });

  it("uses completed function arguments only for the extraction they belong to", async () => {
    const { turn, callbacks } = makeTurn();
    await ready(turn);
    await commit(turn);
    await query(turn);
    await turn.receive({ ...tool, type: "response.function_call_arguments.done", response_id: "query-1" });
    await done(turn, "older", undefined, "cancelled");
    expect(callbacks.ask).not.toHaveBeenCalled();
    await done(turn, "query-1");
    expect(callbacks.ask).toHaveBeenCalledOnce();
  });

  it("forwards a detailed utterance without truncating it", async () => {
    const { turn, callbacks } = makeTurn();
    const text = "What changed since yesterday? " + "Check the latest review notes. ".repeat(35);
    await ready(turn);
    await commit(turn);
    await query(turn);
    await done(turn, "query-1", [{ ...tool, arguments: JSON.stringify({ question: text.trim() }) }]);
    expect(callbacks.ask).toHaveBeenCalledExactlyOnceWith(text.trim(), expect.any(AbortSignal));
  });

  it("speaks a grounded local refinement without submitting another native prompt", async () => {
    const { turn, callbacks } = makeTurn();
    await firstReply(turn);
    await done(turn, "reply-1");
    await turn.receive({ type: "output_audio_buffer.stopped", response_id: "reply-1" });
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-2", [{
      ...tool, name: "answer_in_voice", call_id: "filter",
      arguments: JSON.stringify({ answer: "Only Task A is in the backlog." }),
    }]);
    expect(callbacks.ask).toHaveBeenCalledTimes(1);
    expect(callbacks.send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "response.create", response: expect.objectContaining({
        metadata: { purpose: "coordinator_voice_reply", input_id: "audio-2" },
        instructions: expect.stringContaining("Only Task A is in the backlog."),
      }),
    }));
  });

  it("waits for the current native result before answering a spoken refinement", async () => {
    const { turn, callbacks } = makeTurn();
    let finish!: () => void;
    callbacks.ask.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({
        status: "completed", sessionId: "session-1", turnId: "native-1", text: nativeReply,
      });
    }));
    await ready(turn);
    await commit(turn);
    await query(turn);
    const native = done(turn, "query-1", [tool]);
    expect(callbacks.beginNativeWait).toHaveBeenCalledOnce();
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-2", [{
      ...tool, name: "wait_for_agent", call_id: "defer-1", arguments: "{}",
    }]);
    finish();
    await native;
    expect(callbacks.ask).toHaveBeenCalledTimes(1);
    expect(callbacks.send.mock.calls.map(([event]) => event.response?.metadata?.purpose))
      .not.toContain("coordinator_voice_reply");
    expect(callbacks.send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "response.create", response: expect.objectContaining({
        metadata: { purpose: "coordinator_voice_question", input_id: "audio-2", retry: "1" },
        tool_choice: "none",
      }),
    }));
    await query(turn, "audio-2", "retry", true);
    await done(turn, "retry", [{
      type: "message", role: "assistant", content: [{ type: "output_text", text: "Only Task A." }],
    }]);
    expect(callbacks.beginReply).toHaveBeenCalledOnce();
    expect(callbacks.ask).toHaveBeenCalledOnce();
  });

  it("keeps a native result in context without speaking over an uncommitted follow-up", async () => {
    const { turn, callbacks } = makeTurn();
    let finish!: () => void;
    callbacks.ask.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({
        status: "completed", sessionId: "session-1", turnId: "native-1", text: nativeReply,
      });
    }));
    await ready(turn);
    await commit(turn);
    await query(turn);
    const native = done(turn, "query-1", [tool]);
    await turn.receive({ type: "input_audio_buffer.speech_started", item_id: "audio-2" });
    finish();
    await native;
    expect(callbacks.beginReply).not.toHaveBeenCalled();
    expect(callbacks.send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "conversation.item.create", item: expect.objectContaining({ output: nativeReply }),
    }));
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-2", [{
      ...tool, name: "answer_in_voice", call_id: "local",
      arguments: JSON.stringify({ answer: "Only Task A." }),
    }]);
    expect(callbacks.beginReply).toHaveBeenCalledOnce();
    expect(callbacks.ask).toHaveBeenCalledOnce();
  });

  it("serializes a distinct native action and only prepares the newer reply", async () => {
    const { turn, callbacks } = makeTurn();
    let finish!: () => void;
    callbacks.ask.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({
        status: "completed", sessionId: "session-1", turnId: "native-1", text: nativeReply,
      });
    }));
    await ready(turn);
    await commit(turn);
    await query(turn);
    const native = done(turn, "query-1", [tool]);
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    const action = {
      ...tool, call_id: "action-2", arguments: JSON.stringify({ question: "Assign Task A to me." }),
    };
    await done(turn, "query-2", [action]);
    await done(turn, "query-2", [action]);
    expect(callbacks.ask).toHaveBeenCalledTimes(1);
    finish();
    await native;
    expect(callbacks.ask.mock.calls.map(([text]) => text)).toEqual([question, "Assign Task A to me."]);
    expect(callbacks.beginReply).toHaveBeenCalledOnce();
    expect(callbacks.send).toHaveBeenLastCalledWith(expect.objectContaining({
      response: expect.objectContaining({
        metadata: { purpose: "coordinator_voice_reply", input_id: "audio-2" },
      }),
    }));
  });

  it("shows changing audio captions from only the matching spoken reply", async () => {
    const { turn, callbacks } = makeTurn();
    const transcript = {
      response_id: "reply-1", item_id: "message", output_index: 0, content_index: 0,
    };
    await firstReply(turn);
    await turn.receive({ type: "response.output_audio_transcript.delta", ...transcript, delta: "The " });
    await turn.receive({
      type: "response.output_audio_transcript.delta", ...transcript, response_id: "query-1", delta: "stale",
    });
    await turn.receive({ type: "response.output_audio_transcript.delta", ...transcript, delta: "issue" });
    expect(callbacks.onCaption.mock.calls).toEqual([["The "], ["The issue"]]);
    await turn.receive({ type: "response.output_audio_transcript.done", ...transcript, transcript: "The issue is ready." });
    expect(callbacks.onCaption).toHaveBeenLastCalledWith("The issue is ready.");
    await done(turn, "reply-1");
    expect(callbacks.onCaption).toHaveBeenLastCalledWith("The issue is ready.");
    await turn.receive({ type: "output_audio_buffer.stopped", response_id: "reply-1" });
    expect(callbacks.onCaption).toHaveBeenLastCalledWith("");
  });

  it("limits caption history and drops the remaining transcript after barge-in", async () => {
    const { turn, callbacks } = makeTurn();
    const transcript = {
      response_id: "reply-1", item_id: "message", output_index: 0, content_index: 0,
    };
    await firstReply(turn);
    await turn.receive({
      type: "response.output_audio_transcript.delta", ...transcript, delta: "A".repeat(800) + "Newest",
    });
    const shown = callbacks.onCaption.mock.lastCall?.[0];
    expect(shown).toHaveLength(320);
    expect(shown).toMatch(/Newest$/);
    await turn.receive({ type: "input_audio_buffer.speech_started", item_id: "followup" });
    expect(callbacks.onCaption).toHaveBeenLastCalledWith("");
    await turn.receive({ type: "response.output_audio_transcript.done", ...transcript, transcript: "Old transcript" });
    expect(callbacks.onCaption).toHaveBeenCalledTimes(2);
  });

  it("reads native activity immediately while a native prompt is still running", async () => {
    const { turn, callbacks, controller } = makeTurn();
    callbacks.ask.mockImplementationOnce((_question, signal) => new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve({
        status: "completed", sessionId: "session-1", turnId: "native-1", text: nativeReply,
      }), { once: true });
    }));
    await ready(turn);
    await commit(turn);
    await query(turn);
    const native = done(turn, "query-1", [tool]);
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-2", [{
      ...tool, name: "get_agent_activity", call_id: "activity", arguments: "{}",
    }]);
    expect(callbacks.ask).toHaveBeenCalledOnce();
    expect(callbacks.interrupt).not.toHaveBeenCalled();
    expect(callbacks.getActivity).toHaveBeenCalledOnce();
    expect(callbacks.send).toHaveBeenCalledWith({
      type: "conversation.item.create",
      item: expect.objectContaining({ call_id: "activity", output: expect.stringContaining("Read logs") }),
    });
    expect(callbacks.send).toHaveBeenLastCalledWith(expect.objectContaining({
      response: expect.objectContaining({
        instructions: expect.stringContaining("Read logs"),
      }),
    }));
    expect(callbacks.beginReply).toHaveBeenCalledOnce();
    controller.abort();
    await native;
    expect(callbacks.interrupt).not.toHaveBeenCalled();
  });

  it("speaks an unavailable status when the read-only activity action fails", async () => {
    const { turn, callbacks } = makeTurn();
    callbacks.getActivity.mockImplementationOnce(() => { throw new Error("denied"); });
    await ready(turn);
    await commit(turn);
    await query(turn);
    await done(turn, "query-1", [{
      ...tool, name: "get_agent_activity", call_id: "activity", arguments: "{}",
    }]);
    expect(callbacks.ask).not.toHaveBeenCalled();
    expect(callbacks.send).toHaveBeenCalledWith({
      type: "conversation.item.create",
      item: expect.objectContaining({ call_id: "activity", output: '{"state":"unavailable"}' }),
    });
    expect(callbacks.beginReply).toHaveBeenCalledOnce();
  });

  it("plays the retained native answer once after a live status update drains", async () => {
    const { turn, callbacks } = makeTurn();
    let finish!: () => void;
    callbacks.ask.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({
        status: "completed", sessionId: "session-1", turnId: "native-1", text: nativeReply,
      });
    }));
    await ready(turn);
    await commit(turn);
    await query(turn);
    const native = done(turn, "query-1", [tool]);
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-2", [{
      ...tool, name: "get_agent_activity", call_id: "activity", arguments: "{}",
    }]);
    await play(turn, "audio-2", "activity-reply");
    finish();
    await native;
    expect(callbacks.beginReply).toHaveBeenCalledTimes(1);
    await done(turn, "activity-reply");
    expect(callbacks.beginReply).toHaveBeenCalledTimes(1);
    await turn.receive({ type: "output_audio_buffer.stopped", response_id: "activity-reply" });
    expect(callbacks.beginReply).toHaveBeenCalledTimes(2);
    expect(callbacks.send).toHaveBeenLastCalledWith(expect.objectContaining({
      response: expect.objectContaining({
        metadata: { purpose: "coordinator_voice_reply", input_id: "audio-1" },
        instructions: expect.stringContaining("Blocks the release"),
      }),
    }));
    await turn.receive({ type: "output_audio_buffer.stopped", response_id: "activity-reply" });
    expect(callbacks.beginReply).toHaveBeenCalledTimes(2);
    expect(callbacks.ask).toHaveBeenCalledOnce();
  });

  it("drops the retained answer when a newer request supersedes the status side question", async () => {
    const { turn, callbacks } = makeTurn();
    let finish!: () => void;
    callbacks.ask.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({
        status: "completed", sessionId: "session-1", turnId: "native-1", text: "Superseded result",
      });
    }));
    await ready(turn);
    await commit(turn);
    await query(turn);
    const native = done(turn, "query-1", [tool]);
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-2", [{
      ...tool, name: "get_agent_activity", call_id: "activity", arguments: "{}",
    }]);
    await play(turn, "audio-2", "activity-reply");
    finish();
    await native;
    await commit(turn, "audio-3");
    await done(turn, "activity-reply", undefined, "cancelled");
    await query(turn, "audio-3", "query-3");
    await done(turn, "query-3", [{
      ...tool, call_id: "new-request", arguments: '{"question":"Review the logs"}',
    }]);
    await turn.receive({ type: "output_audio_buffer.stopped", response_id: "activity-reply" });
    expect(callbacks.ask.mock.calls.map(([text]) => text)).toEqual([question, "Review the logs"]);
    expect(callbacks.beginReply).toHaveBeenCalledTimes(2);
    expect(callbacks.send.mock.calls
      .filter(([event]) => event.response?.metadata?.purpose === "coordinator_voice_reply")
      .map(([event]) => event.response.metadata.input_id)).toEqual(["audio-2", "audio-3"]);
  });

  it("waits for native interruption before sending an explicit redirect once", async () => {
    const { turn, callbacks } = makeTurn();
    let confirm!: () => void;
    callbacks.interrupt.mockImplementationOnce(() => new Promise((resolve) => {
      confirm = () => resolve({ status: "cancelled" });
    }));
    let oldSignal: AbortSignal | undefined;
    let finishOld!: () => void;
    callbacks.ask.mockImplementationOnce((_text, signal) => new Promise((resolve) => {
      oldSignal = signal;
      finishOld = () => resolve({
        status: "completed", sessionId: "session-1", turnId: "native-1", text: "Stale result",
      });
    }));
    await ready(turn);
    await commit(turn);
    await query(turn);
    const native = done(turn, "query-1", [tool]);
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-2", [{ ...tool, call_id: "discard", arguments: '{"question":"Old queued task"}' }]);
    await commit(turn, "audio-3");
    await query(turn, "audio-3", "query-3");
    const stop = { ...tool, name: "interrupt_agent", call_id: "stop", arguments: '{"redirect":"Review the logs"}' };
    const stopping = done(turn, "query-3", [stop]);
    await done(turn, "query-3", [stop]);
    expect(callbacks.interrupt).toHaveBeenCalledOnce();
    expect(callbacks.ask).toHaveBeenCalledOnce();
    expect(oldSignal?.aborted).toBe(false);
    confirm();
    await stopping;
    expect(oldSignal?.aborted).toBe(true);
    expect(callbacks.ask).toHaveBeenCalledOnce();
    finishOld();
    await native;
    expect(callbacks.ask.mock.calls.map(([request]) => request)).toEqual([question, "Review the logs"]);
    expect(callbacks.send.mock.calls.map(([event]) => event.item?.output)).not.toContain("Stale result");
    expect(callbacks.beginReply).toHaveBeenCalledOnce();
  });

  it("holds earlier queued work while interruption confirmation is pending", async () => {
    const { turn, callbacks } = makeTurn();
    let finishNative!: () => void;
    callbacks.ask.mockImplementationOnce(() => new Promise((resolve) => {
      finishNative = () => resolve({
        status: "completed", sessionId: "session-1", turnId: "native-1", text: nativeReply,
      });
    }));
    let confirm!: () => void;
    callbacks.interrupt.mockImplementationOnce(() => new Promise((resolve) => {
      confirm = () => resolve({ status: "idle" });
    }));
    await ready(turn);
    await commit(turn);
    await query(turn);
    const native = done(turn, "query-1", [tool]);
    await commit(turn, "audio-2");
    await query(turn, "audio-2", "query-2");
    await done(turn, "query-2", [{ ...tool, call_id: "queued" }]);
    await commit(turn, "audio-3");
    await query(turn, "audio-3", "query-3");
    const stopping = done(turn, "query-3", [{
      ...tool, name: "interrupt_agent", call_id: "stop", arguments: "{}",
    }]);
    finishNative();
    await native;
    expect(callbacks.ask).toHaveBeenCalledOnce();
    expect(callbacks.beginReply).not.toHaveBeenCalled();
    confirm();
    await stopping;
    expect(callbacks.ask).toHaveBeenCalledOnce();
    expect(callbacks.beginReply).toHaveBeenCalledOnce();
  });

  it("does not redirect when native cancellation is unavailable", async () => {
    const { turn, callbacks } = makeTurn();
    callbacks.interrupt.mockResolvedValueOnce({ status: "unavailable" });
    await ready(turn);
    await commit(turn);
    await query(turn);
    await done(turn, "query-1", [{
      ...tool, name: "interrupt_agent", call_id: "stop", arguments: '{"redirect":"Review the logs"}',
    }]);
    expect(callbacks.interrupt).toHaveBeenCalledOnce();
    expect(callbacks.ask).not.toHaveBeenCalled();
    expect(callbacks.send).toHaveBeenLastCalledWith(expect.objectContaining({
      response: expect.objectContaining({
        instructions: expect.stringContaining("No replacement instruction was sent"),
      }),
    }));
    expect(callbacks.beginReply).toHaveBeenCalledOnce();
  });

  it("routes a live workspace inventory request without narrowing it to the selected agent", async () => {
    const { turn, callbacks } = makeTurn();
    await ready(turn);
    const session = callbacks.send.mock.calls[0]?.[0].session;
    expect(session.instructions).toContain('“Check active running tasks”');
    expect(session.instructions).toContain("Keep the original workspace and task scope");
    expect(session.tools).toEqual(expect.arrayContaining([expect.objectContaining({
      name: "get_agent_activity",
      description: expect.stringContaining("only in the selected conversation"),
    })]));
    await commit(turn);
    await query(turn);
    await done(turn, "query-1", [{
      ...tool, arguments: JSON.stringify({ question: "Check active running tasks" }),
    }]);
    expect(callbacks.ask).toHaveBeenCalledExactlyOnceWith("Check active running tasks", expect.any(AbortSignal));
    expect(callbacks.getActivity).not.toHaveBeenCalled();
  });

  it("renders complete findings without speaking obsolete intentions from the native reply", async () => {
    const { turn, callbacks } = makeTurn();
    callbacks.ask.mockResolvedValueOnce({
      status: "completed", sessionId: "session-1", turnId: "turn", text: "I will check the board. The release task is running.",
    });
    await firstReply(turn);
    const reply = callbacks.send.mock.calls.find(([event]) => event.response?.output_modalities?.[0] === "audio")?.[0];
    expect(reply.response.instructions).toContain("The release task is running.");
    expect(reply.response.instructions).toContain("Omit superseded intentions");
    expect(reply.response.instructions).toContain("Convey every substantive finding");
  });

  it.each(["run an ls command", "sleep for 60 seconds", "tell the agent to run the ls command instead"])(
    "forwards the routed action %s exactly once to the native agent",
    async (instruction) => {
      const { turn, callbacks } = makeTurn();
      await ready(turn);
      await commit(turn);
      await query(turn);
      const delegate = { ...tool, arguments: JSON.stringify({ question: instruction }) };
      await done(turn, "query-1", [delegate]);
      await done(turn, "query-1", [delegate]);
      expect(callbacks.ask).toHaveBeenCalledExactlyOnceWith(instruction, expect.any(AbortSignal));
      expect(callbacks.interrupt).not.toHaveBeenCalled();
    },
  );

  it("can speak a held reply after an uncommitted utterance is muted", async () => {
    const { turn, callbacks } = makeTurn();
    let finish!: () => void;
    callbacks.ask.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({
        status: "completed", sessionId: "session-1", turnId: "native-1", text: nativeReply,
      });
    }));
    await ready(turn);
    await commit(turn);
    await query(turn);
    const native = done(turn, "query-1", [tool]);
    await turn.receive({ type: "input_audio_buffer.speech_started", item_id: "discarded" });
    finish();
    await native;
    expect(callbacks.beginReply).not.toHaveBeenCalled();
    turn.discardSpeechInput();
    expect(callbacks.beginReply).toHaveBeenCalledOnce();
    await commit(turn, "discarded");
    await play(turn);
    expect(callbacks.play).toHaveBeenCalledOnce();
    expect(callbacks.ask).toHaveBeenCalledOnce();
  });

  it("reports an upstream rate limit for the matching extraction response", async () => {
    const { turn, callbacks } = makeTurn();
    await ready(turn);
    await commit(turn);
    await query(turn);
    await expect(turn.receive({
      type: "response.done",
      response: { id: "query-1", status: "failed", status_details: { error: { code: "rate_limit_exceeded" } } },
    })).rejects.toThrow(/usage limits/);
    expect(callbacks.ask).not.toHaveBeenCalled();
  });
});

it("keeps listening after a silent chat reply and displays local answers without audio", async () => {
  const { turn, callbacks } = makeTurn(false);
  await ready(turn);
  await commit(turn);
  await query(turn);
  await done(turn, "query-1", [tool]);
  expect(callbacks.ask).toHaveBeenCalledOnce();
  expect(callbacks.listen).toHaveBeenCalledTimes(2);
  await commit(turn, "audio-2");
  await query(turn, "audio-2", "query-2");
  await done(turn, "query-2", [{
    ...tool, name: "answer_in_voice", call_id: "call-2", arguments: JSON.stringify({ answer: "Which task?" }),
  }]);
  expect(callbacks.onCaption).toHaveBeenLastCalledWith("Which task?");
  expect(callbacks.listen).toHaveBeenCalledTimes(3);
  expect(callbacks.beginReply).not.toHaveBeenCalled();
  expect(callbacks.play).not.toHaveBeenCalled();
  expect(JSON.stringify(callbacks.send.mock.calls)).not.toContain('"output_modalities":["audio"]');
});
