import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoordinatorVoiceConnection } from "./coordinator-connection";
import { closeWarmLink } from "./warm-link";
import { clearHost, type NativeVoiceActions } from "./host";
import { resetSettingsStore, updateSettings } from "./settings";
import { installFakeHost } from "./test-host";

class FakeChannel extends EventTarget {
  readonly readyState = "open";
  readonly close = vi.fn();
  readonly send = vi.fn();

  receive(event: object) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
}

class FakePeer extends EventTarget {
  readonly client = new FakeChannel();
  readonly replaceTrack = vi.fn(async (_track: MediaStreamTrack | null) => {});
  readonly addTransceiver = vi.fn(() => ({ sender: { replaceTrack: this.replaceTrack } }));
  readonly createDataChannel = vi.fn(() => this.client);
  readonly createOffer = vi.fn(async () => ({ type: "offer", sdp: "v=0\r\n" }));
  readonly setLocalDescription = vi.fn(async () => {});
  readonly setRemoteDescription = vi.fn(async () => {});
  readonly close = vi.fn();
  readonly localDescription = { type: "offer", sdp: "v=0\r\n" };
  readonly iceGatheringState = "complete";
  connectionState = "new";

  addServerChannel(channel: FakeChannel) {
    this.dispatchEvent(Object.assign(new Event("datachannel"), { channel }));
  }

  connect() {
    this.connectionState = "connected";
    this.dispatchEvent(new Event("connectionstatechange"));
  }
}

const track = { enabled: true, stop: vi.fn() };
const getUserMedia = vi.fn<() => Promise<unknown>>();
const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
let peer: FakePeer;
let fakeHost: ReturnType<typeof installFakeHost>;

function makeConnection(
  nativeActions: Pick<NativeVoiceActions, "checkAvailable" | "getActivity" | "interrupt"> = {},
  model?: "gpt-realtime-2.1",
  draft?: import("./host").PluginComposerCapability,
) {
  const callbacks = {
    ...nativeActions,
    draft,
    ask: vi.fn(async (_question: string, _signal: AbortSignal) => ({
      status: "completed" as const, text: "Review the release.", sessionId: "session", turnId: "turn",
    })),
    onError: vi.fn(),
    onState: vi.fn(),
    onCaption: vi.fn(),
    onMicrophone: vi.fn(),
    onFinished: vi.fn(),
  };
  const audio = document.createElement("audio");
  const pause = vi.spyOn(audio, "pause").mockImplementation(() => {});
  const play = vi.spyOn(audio, "play").mockResolvedValue(undefined);
  const connection = new CoordinatorVoiceConnection(audio, callbacks, { taskId: "task", sessionId: "session" }, "coral", model);
  return { connection, callbacks, pause, play, audio };
}

describe("OpenAI Realtime WebRTC connection", () => {
  beforeEach(() => {
    peer = new FakePeer();
    fakeHost = installFakeHost();
    fakeHost.fetchMock.mockResolvedValue(new Response("v=0\n"));
    getUserMedia.mockResolvedValue(stream);
    track.stop.mockClear();
    track.enabled = true;
    vi.stubGlobal("MediaStream", class FakeStream {
      private tracks: MediaStreamTrack[] = [];
      addTrack(track: MediaStreamTrack) { this.tracks.push(track); }
      getTracks() { return this.tracks; }
    });
    vi.stubGlobal("RTCPeerConnection", function () { return peer; });
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  });

  afterEach(() => {
    closeWarmLink();
    resetSettingsStore();
    clearHost();
    vi.unstubAllGlobals();
  });

  it("reports each Realtime response to the session that opened the connection", async () => {
    Object.assign(fakeHost.api, { supportsCostEstimates: true });
    await updateSettings({trackCosts:true});
    const { connection } = makeConnection();
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({type:"session.created",session:{model:"gpt-realtime-2.1-mini"}});
      const event = { type: "response.done", response: {
        id: "resp_test", status: "completed", output: [],
        usage: { input_token_details: {audio_tokens:100}, output_token_details: {text_tokens:10} },
      }};
      peer.client.receive(event);
      peer.client.receive(event);
      const posts = fakeHost.fetchMock.mock.calls.filter(([url]) => url === "cost-estimates");
      expect(posts).toHaveLength(1);
      expect(JSON.parse(posts[0]![1].body)).toEqual({
        taskId:"task", sessionId:"session", id:"resp_test", model:"gpt-realtime-2.1-mini",
        durationMs:0, nanoUsd:1024000,
      });
    } finally { connection.stop(); }
  });

  it("streams complete words and only submits an isolated final send command", async () => {
    vi.useFakeTimers();
    const composer = {
      insertText: vi.fn(() => ({ status: "inserted" as const })),
      submit: vi.fn(async () => ({ status: "submitted" as const })),
      focus: vi.fn(),
    };
    const { connection, callbacks } = makeConnection({}, undefined, composer);
    const delta = (item_id: string, delta: string) => peer.client.receive({
      type: "conversation.item.input_audio_transcription.delta", item_id, delta,
    });
    const finish = (item_id: string, transcript: string) => peer.client.receive({
      type: "conversation.item.input_audio_transcription.completed", item_id, transcript,
    });
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      await vi.advanceTimersByTimeAsync(0);
      expect(callbacks.onState).toHaveBeenLastCalledWith("listening");
      delta("a", "Review the side");
      expect(composer.insertText).toHaveBeenCalledExactlyOnceWith("Review the");
      delta("a", "bar.");
      await vi.advanceTimersByTimeAsync(1100);
      expect(peer.client.send).toHaveBeenCalledWith(JSON.stringify({ type: "input_audio_buffer.commit" }));
      finish("a", "Review the sidebar.");
      expect(composer.insertText).toHaveBeenLastCalledWith("sidebar.");
      delta("leading", " Review the side");
      await vi.advanceTimersByTimeAsync(1100);
      finish("leading", "Review the sidebar.");
      expect(composer.insertText).toHaveBeenLastCalledWith("sidebar.");
      delta("revised", "Keep this draft ");
      await vi.advanceTimersByTimeAsync(1100);
      finish("revised", "Kandev, send.");
      expect(composer.insertText).toHaveBeenLastCalledWith("Keep this draft");
      expect(composer.submit).not.toHaveBeenCalled();
      expect(callbacks.onError).not.toHaveBeenCalled();
      delta("b", "Kandev, send");
      delta("b", " this tomorrow.");
      await vi.advanceTimersByTimeAsync(1100);
      finish("b", "Kandev, send this tomorrow.");
      expect(composer.submit).not.toHaveBeenCalled();
      composer.insertText.mockClear();
      delta("c", "Kan d");
      delta("c", "ev, ");
      delta("c", "send message!");
      await vi.advanceTimersByTimeAsync(1100);
      expect(composer.submit).not.toHaveBeenCalled();
      finish("c", "Kandev, send message!");
      finish("c", "Kandev, send message!");
      expect(composer.submit).toHaveBeenCalledOnce();
      expect(composer.insertText).not.toHaveBeenCalled();
      expect(callbacks.ask).not.toHaveBeenCalled();
      expect(callbacks.onError).not.toHaveBeenCalled();
      delta("d", "Kandev, send");
      await vi.advanceTimersByTimeAsync(1100);
      connection.stop();
      finish("d", "Kandev, send");
      expect(composer.submit).toHaveBeenCalledOnce();
    } finally {
      connection.stop();
      vi.useRealTimers();
    }
  });

  function draftComposer() {
    return {
      insertText: vi.fn((_text: string) => ({ status: "inserted" as const })),
      submit: vi.fn(async () => ({ status: "submitted" as const })),
      focus: vi.fn(),
    };
  }
  const transcription = (type: string, item_id: string, rest: object) => peer.client.receive({
    type: `conversation.item.input_audio_transcription.${type}`, item_id, ...rest,
  });
  const committed = (item_id: string) => peer.client.receive({ type: "input_audio_buffer.committed", item_id });

  it("inserts the last word before it finishes dictation", async () => {
    vi.useFakeTimers();
    const composer = draftComposer();
    const { connection, callbacks } = makeConnection({}, undefined, composer);
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      await vi.advanceTimersByTimeAsync(0);
      expect(callbacks.onMicrophone).toHaveBeenLastCalledWith(true);
      transcription("delta", "a", { delta: "Check the QA" });
      expect(composer.insertText).toHaveBeenCalledExactlyOnceWith("Check the");

      connection.finish();
      expect(callbacks.onMicrophone).toHaveBeenLastCalledWith(false);
      expect(callbacks.onState).toHaveBeenLastCalledWith("finishing");
      await vi.advanceTimersByTimeAsync(500);
      expect(peer.client.send).toHaveBeenLastCalledWith(JSON.stringify({ type: "input_audio_buffer.commit" }));
      expect(callbacks.onFinished).not.toHaveBeenCalled();
      committed("a");
      transcription("completed", "a", { transcript: "Check the QA" });
      await vi.advanceTimersByTimeAsync(0);
      expect(composer.insertText).toHaveBeenLastCalledWith("QA");
      expect(callbacks.onFinished).toHaveBeenCalledExactlyOnceWith({ unsent: true, byCommand: false });
      expect(callbacks.onState).toHaveBeenLastCalledWith("idle");
      expect(track.stop).toHaveBeenCalled();
    } finally {
      connection.stop();
      vi.useRealTimers();
    }
  });

  it("keeps streamed text when the final transcript never arrives", async () => {
    vi.useFakeTimers();
    const composer = draftComposer();
    const { connection, callbacks } = makeConnection({}, undefined, composer);
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      await vi.advanceTimersByTimeAsync(0);
      transcription("delta", "a", { delta: "Open the PR" });
      connection.finish();
      await vi.advanceTimersByTimeAsync(4000);
      expect(composer.insertText).toHaveBeenLastCalledWith("PR");
      expect(callbacks.onFinished).toHaveBeenCalledOnce();
      expect(callbacks.onError).not.toHaveBeenCalled();
    } finally {
      connection.stop();
      vi.useRealTimers();
    }
  });

  it("treats a refused empty commit as the end, not an error", async () => {
    vi.useFakeTimers();
    const { connection, callbacks } = makeConnection({}, undefined, draftComposer());
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      await vi.advanceTimersByTimeAsync(0);
      connection.finish();
      await vi.advanceTimersByTimeAsync(500);
      peer.client.receive({ type: "error" });
      await vi.advanceTimersByTimeAsync(0);
      expect(callbacks.onFinished).toHaveBeenCalledExactlyOnceWith({ unsent: false, byCommand: false });
      expect(callbacks.onError).not.toHaveBeenCalled();
    } finally {
      connection.stop();
      vi.useRealTimers();
    }
  });

  it("continues the same connection when the user talks again while it finishes", async () => {
    vi.useFakeTimers();
    const { connection, callbacks } = makeConnection({}, undefined, draftComposer());
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      await vi.advanceTimersByTimeAsync(0);
      connection.finish();
      await vi.advanceTimersByTimeAsync(100);
      expect(connection.resume()).toBe(true);
      expect(callbacks.onState).toHaveBeenLastCalledWith("listening");
      await vi.advanceTimersByTimeAsync(5000);
      expect(callbacks.onFinished).not.toHaveBeenCalled();
      expect(track.enabled).toBe(true);
    } finally {
      connection.stop();
      vi.useRealTimers();
    }
  });

  it("stops on a spoken command and does not type it", async () => {
    vi.useFakeTimers();
    const composer = draftComposer();
    const { connection, callbacks } = makeConnection({}, undefined, composer);
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      await vi.advanceTimersByTimeAsync(0);
      transcription("delta", "a", { delta: "Can dev stop listening" });
      await vi.advanceTimersByTimeAsync(1100);
      committed("a");
      transcription("completed", "a", { transcript: "Can dev stop listening." });
      expect(callbacks.onState).toHaveBeenLastCalledWith("finishing");
      await vi.advanceTimersByTimeAsync(4000);
      expect(composer.insertText).not.toHaveBeenCalled();
      expect(callbacks.onFinished).toHaveBeenCalledExactlyOnceWith({ unsent: false, byCommand: true });
    } finally {
      connection.stop();
      vi.useRealTimers();
    }
  });

  it("sends languages, vocabulary and speed for dictation only", async () => {
    await updateSettings({ cloudLanguages: ["en", "pt"], vocabulary: ["QA"], liveSpeed: "accurate" });
    const { connection } = makeConnection({}, undefined, draftComposer());
    await connection.start();
    const body = JSON.parse(fakeHost.fetchMock.mock.lastCall?.[1].body).body;
    expect(body.hints).toMatchObject({ languages: ["en", "pt"], keywords: ["QA"], delay: expect.any(String) });
    connection.stop();
  });

  it("does not prompt for the microphone or reach Realtime after denied access", async () => {
    const checkAvailable = vi.fn(async () => false);
    const { connection, callbacks } = makeConnection({ checkAvailable });
    const captures = getUserMedia.mock.calls.length;
    await connection.start();
    expect(checkAvailable).toHaveBeenCalledOnce();
    expect(getUserMedia.mock.calls.length).toBe(captures);
    expect(fakeHost.fetchMock).not.toHaveBeenCalled();
    expect(callbacks.onError).toHaveBeenCalledWith(expect.stringContaining("administrator access"));
  });

  it("requests browser permission only on a fresh click after access verification", async () => {
    const { connection, callbacks } = makeConnection({ checkAvailable: vi.fn(async () => true) });
    const captures = getUserMedia.mock.calls.length;
    const starting = connection.start();
    await vi.waitFor(() => expect(callbacks.onState).toHaveBeenLastCalledWith("awaiting-microphone"));
    expect(getUserMedia.mock.calls.length).toBe(captures);
    connection.enableMicrophone();
    expect(getUserMedia.mock.calls.length).toBe(captures + 1);
    await starting;
    expect(fakeHost.fetchMock).toHaveBeenCalledOnce();
    connection.stop();
  });

  it.each(["active gesture", "granted permission"])("opens on one click with %s", async (condition) => {
    const navigatorStub = {
      mediaDevices: { getUserMedia },
      userActivation: { isActive: condition === "active gesture" },
      permissions: { query: vi.fn(async () => ({ state: "granted" })) },
    };
    vi.stubGlobal("navigator", navigatorStub);
    const { connection, callbacks } = makeConnection({ checkAvailable: vi.fn(async () => true) });
    const captures = getUserMedia.mock.calls.length;
    const starting = connection.start();
    try {
      await vi.waitFor(() => expect(getUserMedia.mock.calls.length).toBe(captures + 1));
      await starting;
      expect(callbacks.onState).not.toHaveBeenCalledWith("awaiting-microphone");
    } finally {
      connection.stop();
    }
  });

  it("settles the attempt when the browser prompt times out and releases a late microphone grant", async () => {
    vi.useFakeTimers();
    try {
      let grant!: (result: unknown) => void;
      getUserMedia.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
      const { connection, callbacks } = makeConnection({ checkAvailable: vi.fn(async () => true) });
      const starting = connection.start();
      await vi.advanceTimersByTimeAsync(0);
      connection.enableMicrophone();
      expect(callbacks.onState).toHaveBeenLastCalledWith("requesting");
      await vi.advanceTimersByTimeAsync(30_000);
      await starting;
      expect(callbacks.onState).toHaveBeenLastCalledWith("idle");
      expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/site controls/i));
      expect(fakeHost.fetchMock).not.toHaveBeenCalled();
      grant(stream);
      await vi.advanceTimersByTimeAsync(0);
      expect(track.stop).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a microphone grant that arrives after the composer disappears", async () => {
    let resolve!: (result: unknown) => void;
    getUserMedia.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const { connection, pause } = makeConnection();
    const starting = connection.start();
    connection.stop();
    resolve(stream);
    await starting;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(fakeHost.fetchMock).not.toHaveBeenCalled();
    expect(peer.createOffer).not.toHaveBeenCalled();
    expect(pause).toHaveBeenCalledOnce();
  });

  it("aborts pending SDP before applying an answer to an old peer", async () => {
    let resolve!: (result: Response) => void;
    fakeHost.fetchMock.mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }));
    const { connection } = makeConnection();
    const starting = connection.start();
    await vi.waitFor(() => expect(fakeHost.fetchMock).toHaveBeenCalledOnce());
    const [url, request] = fakeHost.fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("actions/voice.signal");
    expect(JSON.parse(String(request.body))).toEqual({ taskId: "task", sessionId: "session", body: { sdp: "v=0\r\n" } });
    expect(request.headers).toEqual({ "Content-Type": "application/json" });
    connection.stop();
    expect(request.signal?.aborted).toBe(true);
    resolve(new Response("v=0\n"));
    await starting;
    expect(peer.setRemoteDescription).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("passes the selected model to the server when creating the next Realtime connection", async () => {
    const { connection } = makeConnection({}, "gpt-realtime-2.1");
    try {
      await connection.start();
      expect(fakeHost.fetchMock).toHaveBeenCalledExactlyOnceWith(
        "actions/voice.signal",
        expect.objectContaining({ method: "POST", body: JSON.stringify({ taskId: "task", sessionId: "session", body: { sdp: "v=0\r\n", model: "gpt-realtime-2.1" } }) }),
      );
    } finally {
      connection.stop();
    }
  });

  it.each([
    ["openai_key_missing", /Configure an OpenAI API key/],
    ["openai_key_rejected", /Check the OpenAI API key and its project permissions/],
    ["openai_rate_limited", /Check your OpenAI project’s usage limits/],
    ["openai_quota_exceeded", /Check billing and credits/],
    ["openai_model_unavailable", /OpenAI project has access to the Realtime model/],
    ["openai_offer_rejected", /OpenAI rejected the WebRTC offer/],
    ["openai_unavailable", /OpenAI Realtime is temporarily unavailable/],
    ["unknown", /voice signaling request failed/],
  ])("shows a safe message for signaling code %s", async (code, message) => {
    fakeHost.fetchMock.mockResolvedValueOnce(Response.json(
      { code, error: "raw provider text that must not be displayed" },
      { status: 502 },
    ));
    const { connection, callbacks } = makeConnection();
    await connection.start();
    expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(message));
    expect(peer.setRemoteDescription).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("identifies a failed local WebRTC offer before contacting the relay", async () => {
    peer.createOffer.mockRejectedValueOnce(new Error("browser details"));
    const { connection, callbacks } = makeConnection();
    await connection.start();
    expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/could not prepare a WebRTC offer/i));
    expect(fakeHost.fetchMock).not.toHaveBeenCalled();
  });

  it("reports permission denied with an actionable microphone message", async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
    const { connection, callbacks } = makeConnection();
    await connection.start();
    expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Allow microphone access/));
    expect(fakeHost.fetchMock).not.toHaveBeenCalled();
  });

  it("reports an invalid or incompatible remote SDP separately from signaling", async () => {
    peer.setRemoteDescription.mockRejectedValueOnce(new Error("browser details"));
    const { connection, callbacks } = makeConnection();
    await connection.start();
    expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/could not apply the WebRTC answer/i));
  });

  it("reports timed-out WebRTC negotiation after accepting the server answer", async () => {
    vi.useFakeTimers();
    try {
      const { connection, callbacks } = makeConnection();
      await connection.start();
      expect(callbacks.onState).toHaveBeenLastCalledWith("connecting");
      await vi.advanceTimersByTimeAsync(20_000);
      expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/timed out while connecting the audio/i));
    } finally {
      vi.useRealTimers();
    }
  });

  it("distinguishes a missing Realtime session from a failed WebRTC connection", async () => {
    vi.useFakeTimers();
    try {
      const { connection, callbacks } = makeConnection();
      await connection.start();
      peer.connect();
      expect(callbacks.onState).toHaveBeenLastCalledWith("initializing");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/voice session did not become ready/i));
    } finally {
      vi.useRealTimers();
    }
  });

  it("mutes microphone uplink during extraction and exposes manual playback if autoplay fails", async () => {
    const interrupt = vi.fn(async () => ({ status: "cancelled" as const }));
    const { connection, callbacks, play, audio } = makeConnection({ interrupt });
    await connection.start();
    peer.connect();
    peer.client.receive({ type: "session.created" });
    peer.client.receive({ type: "session.updated" });
    await vi.waitFor(() => expect(callbacks.onState).toHaveBeenLastCalledWith("listening"));
    peer.client.receive({ type: "input_audio_buffer.committed", item_id: "audio" });
    expect(track.enabled).toBe(false);
    expect(callbacks.onState).toHaveBeenLastCalledWith("processing");
    expect(track.stop).not.toHaveBeenCalled();
    peer.client.receive({ type: "response.created", response: {
      id: "query", metadata: { purpose: "coordinator_voice_question", input_id: "audio" },
    } });
    peer.client.receive({ type: "response.done", response: { id: "query", status: "completed", output: [{
      type: "function_call", status: "completed", name: "ask_agent", call_id: "call",
      arguments: JSON.stringify({ question: "Any updates?" }),
    }] } });
    await vi.waitFor(() => expect(peer.client.send).toHaveBeenCalledTimes(4));
    peer.dispatchEvent(Object.assign(new Event("track"), { track: { kind: "audio", stop: vi.fn() } }));
    play.mockRejectedValueOnce(new DOMException("Autoplay blocked", "NotAllowedError"));
    peer.client.receive({ type: "response.created", response: {
      id: "reply", metadata: { purpose: "coordinator_voice_reply", input_id: "audio" },
    } });
    expect(track.enabled).toBe(true);
    peer.client.receive({
      type: "response.output_audio_transcript.delta", response_id: "reply",
      item_id: "audio-output", output_index: 0, content_index: 0, delta: "Review the release",
    });
    expect(callbacks.onCaption).toHaveBeenLastCalledWith("Review the release");
    await vi.waitFor(() => expect(callbacks.onState).toHaveBeenLastCalledWith("playback-blocked"));
    expect(audio.controls).toBe(true);
    audio.dispatchEvent(new Event("playing"));
    expect(callbacks.onState).toHaveBeenLastCalledWith("speaking");
    peer.client.receive({ type: "input_audio_buffer.speech_started", item_id: "follow-up" });
    expect(audio.muted).toBe(true);
    expect(callbacks.onCaption).toHaveBeenLastCalledWith("");
    expect(track.enabled).toBe(true);
    expect(interrupt).not.toHaveBeenCalled();
    connection.stop();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("keeps the microphone open during a pending coordinator call", async () => {
    vi.useFakeTimers();
    const { connection, callbacks } = makeConnection();
    let askSignal: AbortSignal | undefined;
    callbacks.ask.mockImplementationOnce((_question: string, signal: AbortSignal) => {
      askSignal = signal;
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve({
          status: "completed", text: "Late result.", sessionId: "session", turnId: "turn",
        }), { once: true });
      });
    });
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      peer.client.receive({ type: "session.updated" });
      await vi.waitFor(() => expect(callbacks.onState).toHaveBeenLastCalledWith("listening"));
      peer.client.receive({ type: "input_audio_buffer.committed", item_id: "audio" });
      peer.client.receive({ type: "response.created", response: {
        id: "query", metadata: { purpose: "coordinator_voice_question", input_id: "audio" },
      } });
      peer.client.receive({ type: "response.done", response: { id: "query", status: "completed", output: [{
        type: "function_call", status: "completed", name: "ask_agent", call_id: "call",
        arguments: JSON.stringify({ question: "Any updates?" }),
      }] } });
      await vi.waitFor(() => expect(callbacks.ask).toHaveBeenCalledOnce());
      expect(track.enabled).toBe(true);
      expect(callbacks.onState).toHaveBeenLastCalledWith("waiting");
      await vi.advanceTimersByTimeAsync(125_000);
      expect(callbacks.onState).toHaveBeenLastCalledWith("waiting");
      expect(callbacks.onError).not.toHaveBeenCalled();
    } finally {
      connection.stop();
      vi.useRealTimers();
    }
    expect(askSignal?.aborted).toBe(true);
    expect(track.stop).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(peer.client.send).toHaveBeenCalledTimes(2);
  });

  it("opens the microphone before a locally routed reply starts generating", async () => {
    const { connection, callbacks } = makeConnection();
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      peer.client.receive({ type: "session.updated" });
      await vi.waitFor(() => expect(callbacks.onState).toHaveBeenLastCalledWith("listening"));
      peer.client.receive({ type: "input_audio_buffer.committed", item_id: "audio" });
      peer.client.receive({ type: "response.created", response: {
        id: "query", metadata: { purpose: "coordinator_voice_question", input_id: "audio" },
      } });
      peer.client.receive({ type: "response.done", response: { id: "query", status: "completed", output: [{
        type: "function_call", status: "completed", name: "answer_in_voice", call_id: "local",
        arguments: JSON.stringify({ answer: "Already answered." }),
      }] } });
      expect(callbacks.ask).not.toHaveBeenCalled();
      expect(track.enabled).toBe(true);
      expect(callbacks.onState).toHaveBeenLastCalledWith("preparing-reply");
      expect(peer.client.send).toHaveBeenCalledTimes(4);
    } finally {
      connection.stop();
    }
  });

  it("keeps the microphone muted through reply playback and drops buffered speech", async () => {
    const { connection, callbacks, audio, play } = makeConnection();
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      peer.client.receive({ type: "session.updated" });
      await vi.waitFor(() => expect(callbacks.onState).toHaveBeenLastCalledWith("listening"));
      peer.client.receive({ type: "input_audio_buffer.committed", item_id: "audio" });
      connection.setMuted(true);
      peer.client.receive({ type: "response.created", response: {
        id: "query", metadata: { purpose: "coordinator_voice_question", input_id: "audio" },
      } });
      peer.client.receive({ type: "response.done", response: { id: "query", status: "completed", output: [{
        type: "function_call", status: "completed", name: "ask_agent", call_id: "call",
        arguments: JSON.stringify({ question: "Any updates?" }),
      }] } });
      await vi.waitFor(() => expect(callbacks.onState).toHaveBeenLastCalledWith("preparing-reply"));
      expect(track.enabled).toBe(false);
      peer.dispatchEvent(Object.assign(new Event("track"), { track: { kind: "audio", stop: vi.fn() } }));
      peer.client.receive({ type: "response.created", response: {
        id: "reply", metadata: { purpose: "coordinator_voice_reply", input_id: "audio" },
      } });
      expect(track.enabled).toBe(false);
      peer.client.receive({ type: "input_audio_buffer.speech_started", item_id: "buffered" });
      expect(audio.muted).toBe(false);
      expect(play).toHaveBeenCalledOnce();
      connection.setMuted(false);
      expect(track.enabled).toBe(true);
      peer.client.receive({ type: "input_audio_buffer.committed", item_id: "buffered" });
      expect(callbacks.onState).toHaveBeenLastCalledWith("speaking");
      expect(audio.muted).toBe(false);
      expect(callbacks.ask).toHaveBeenCalledOnce();
    } finally {
      connection.stop();
    }
  });

  it("parks the listening idle timer while muted and restarts it when unmuted", async () => {
    vi.useFakeTimers();
    try {
      const { connection, callbacks } = makeConnection();
      connection.setMuted(true);
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      peer.client.receive({ type: "session.updated" });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(callbacks.onState).toHaveBeenLastCalledWith("listening");
      expect(track.enabled).toBe(false);
      expect(track.stop).not.toHaveBeenCalled();
      connection.setMuted(false);
      expect(track.enabled).toBe(true);
      await vi.advanceTimersByTimeAsync(44_999);
      expect(track.stop).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(callbacks.onState).toHaveBeenLastCalledWith("idle");
      expect(track.stop).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves WebRTC setup timeouts while muted", async () => {
    vi.useFakeTimers();
    try {
      const { connection, callbacks } = makeConnection();
      connection.setMuted(true);
      await connection.start();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/timed out while connecting the audio/i));
      expect(callbacks.onState).toHaveBeenLastCalledWith("idle");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([["5m", 300_000], ["30m", 1_800_000], ["never", 3_600_000]] as const)(
    "applies the personal %s idle timeout after unmuting",
    async (idleTimeout, duration) => {
      await updateSettings({ agentIdleTimeout: idleTimeout });
      vi.useFakeTimers();
      const { connection, callbacks } = makeConnection();
      try {
        await connection.start();
        peer.connect();
        peer.client.receive({ type: "session.created" });
        peer.client.receive({ type: "session.updated" });
        await vi.advanceTimersByTimeAsync(1);
        connection.setMuted(true);
        await vi.advanceTimersByTimeAsync(duration);
        connection.setMuted(false);
        await vi.advanceTimersByTimeAsync(duration - 1);
        expect(callbacks.onState).toHaveBeenLastCalledWith("listening");
        await vi.advanceTimersByTimeAsync(1);
        expect(callbacks.onState).toHaveBeenLastCalledWith(idleTimeout === "never" ? "listening" : "idle");
      } finally {
        connection.stop();
        vi.useRealTimers();
      }
    },
  );

  it("keeps a phrase that starts just before the silence deadline", async () => {
    vi.useFakeTimers();
    const { connection, callbacks } = makeConnection();
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      peer.client.receive({ type: "session.updated" });
      await vi.advanceTimersByTimeAsync(44_999);
      peer.client.receive({ type: "input_audio_buffer.speech_started", item_id: "speech" });
      await vi.advanceTimersByTimeAsync(2_000);
      peer.client.receive({ type: "input_audio_buffer.committed", item_id: "speech" });
      expect(callbacks.onState).toHaveBeenLastCalledWith("processing");
    } finally {
      connection.stop();
      vi.useRealTimers();
    }
  });

  it("closes the microphone and peer after a bounded silence", async () => {
    vi.useFakeTimers();
    try {
      const { connection, callbacks } = makeConnection();
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      peer.client.receive({ type: "session.updated" });
      await vi.advanceTimersByTimeAsync(45_000);
      expect(callbacks.onState).toHaveBeenLastCalledWith("idle");
      expect(callbacks.onError).not.toHaveBeenCalled();
      expect(track.stop).toHaveBeenCalledOnce();
      expect(peer.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])("registers explicit interruption only when preflight advertises it (%s)", async (allowed) => {
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia }, userActivation: { isActive: true } });
    const interrupt = vi.fn(async () => ({ status: "idle" as const }));
    const { connection } = makeConnection({ checkAvailable: async () => ({ interrupt: allowed }), interrupt });
    try {
      await connection.start();
      peer.connect();
      peer.client.receive({ type: "session.created" });
      const event = JSON.parse(peer.client.send.mock.calls[0]?.[0]);
      expect(event.session.tools.some((tool: { name: string }) => tool.name === "interrupt_agent")).toBe(allowed);
    } finally {
      connection.stop();
    }
    expect(interrupt).not.toHaveBeenCalled();
  });

  it("uses the browser-created oai-events channel after the peer connects", async () => {
    const { connection, callbacks } = makeConnection();
    await connection.start();
    const server = new FakeChannel();
    peer.addServerChannel(server);
    server.receive({ type: "session.created" });
    expect(peer.createDataChannel).toHaveBeenCalledExactlyOnceWith("oai-events");
    expect(peer.client.send).not.toHaveBeenCalled();
    peer.connect();
    expect(server.send).not.toHaveBeenCalled();
    peer.client.receive({ type: "session.created" });
    expect(peer.client.send).toHaveBeenCalledOnce();
    expect(server.send).not.toHaveBeenCalled();
    expect(peer.replaceTrack).not.toHaveBeenCalled();
    peer.client.receive({ type: "session.updated" });
    await vi.waitFor(() => expect(peer.replaceTrack).toHaveBeenCalledExactlyOnceWith(track));
    await vi.waitFor(() => expect(callbacks.onState).toHaveBeenLastCalledWith("listening"));
    connection.stop();
    expect(peer.client.close).toHaveBeenCalledOnce();
  });
});
