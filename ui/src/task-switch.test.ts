import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CoordinatorVoiceConnection, type VoiceCallbacks } from "./coordinator-connection";
import { DictationController, type DictationOptions } from "./dictation";
import { registerComposer, resetHeldText } from "./held-text";
import { clearHost, type PluginComposerCapability } from "./host";
import { resetSettingsStore, updateSettings } from "./settings";
import { installFakeHost } from "./test-host";
import { closeWarmLink } from "./warm-link";

/** Answers like OpenAI: in order, and only to what was asked. */
class Channel extends EventTarget {
  readyState = "open";
  sent: { type: string; item_id?: string; response_id?: string }[] = [];
  silent = false;
  close() { this.readyState = "closed"; }
  send(data: string) {
    const event = JSON.parse(data);
    this.sent.push(event);
    if (this.silent) return;
    queueMicrotask(() => {
      if (event.type === "input_audio_buffer.clear") this.receive({ type: "input_audio_buffer.cleared" });
      if (event.type === "conversation.item.delete") this.receive({ type: "conversation.item.deleted", item_id: event.item_id });
      if (event.type === "response.cancel") this.receive({ type: "response.done", response: { id: event.response_id, status: "cancelled" } });
      if (event.type === "session.update") this.receive({ type: "session.updated" });
    });
  }
  receive(event: object) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
  types() { return this.sent.map(({ type }) => type); }
}

class Peer extends EventTarget {
  channel = new Channel();
  replaceTrack = vi.fn(async (_track: unknown) => {});
  addTransceiver = () => ({ sender: { replaceTrack: this.replaceTrack } });
  createDataChannel = () => this.channel;
  createOffer = async () => ({ type: "offer", sdp: "v=0\r\n" });
  setLocalDescription = async () => {};
  localDescription = { sdp: "v=0\r\n" };
  iceGatheringState = "complete";
  connectionState = "new";
  close = vi.fn(() => { this.channel.close(); });
  setRemoteDescription = async () => {
    this.connectionState = "connected";
    this.dispatchEvent(new Event("connectionstatechange"));
    this.channel.receive({ type: "session.created", session: { model: "gpt-realtime-2.1-mini" } });
  };
}

let peers: Peer[];
let fakeHost: ReturnType<typeof installFakeHost>;
const track = { enabled: true, stop: vi.fn(), kind: "audio" };
const getUserMedia = vi.fn(async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }));
const transcript = "conversation.item.input_audio_transcription.";
const settle = () => vi.advanceTimersByTimeAsync(400);

beforeEach(() => {
  vi.useFakeTimers();
  peers = [];
  getUserMedia.mockClear();
  track.stop.mockClear();
  fakeHost = installFakeHost();
  fakeHost.fetchMock.mockImplementation(async () => new Response("v=0\n"));
  vi.stubGlobal("RTCPeerConnection", function () {
    const peer = new Peer();
    peers.push(peer);
    return peer;
  });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia }, userActivation: { isActive: true } });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  closeWarmLink();
  resetHeldText();
  resetSettingsStore();
  clearHost();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function composer() {
  let gone = false;
  const words: string[] = [];
  return {
    words,
    leave() { gone = true; },
    insertText: vi.fn((text: string) => {
      if (gone) return { status: "unavailable" as const };
      words.push(text);
      return { status: "inserted" as const };
    }),
    focus: vi.fn(),
    submit: vi.fn(async () => ({ status: gone ? "unavailable" as const : "submitted" as const })),
  };
}

function target(taskId: string, draft?: PluginComposerCapability, extra: Partial<VoiceCallbacks> = {}) {
  const callbacks = {
    draft,
    checkAvailable: vi.fn(async (_signal: AbortSignal) => true),
    ask: vi.fn((_question: string, _signal: AbortSignal) => new Promise<never>(() => {})),
    onState: vi.fn(), onCaption: vi.fn(), onError: vi.fn(), onMicrophone: vi.fn(), onFinished: vi.fn(),
    ...extra,
  };
  return { callbacks, audio: document.createElement("audio"), scope: { taskId, sessionId: `${taskId}-session` } };
}

function open({ audio, callbacks, scope }: ReturnType<typeof target>) {
  return new CoordinatorVoiceConnection(audio, callbacks, scope, "marin");
}

function say(channel: Channel, item: string, words: string, final = false) {
  channel.receive(final
    ? { type: `${transcript}completed`, item_id: item, transcript: words }
    : { type: `${transcript}delta`, item_id: item, delta: words });
}

async function dictating() {
  const draftA = composer();
  const a = target("a", draftA);
  const connection = open(a);
  await connection.start();
  await settle();
  expect(a.callbacks.onState).toHaveBeenLastCalledWith("listening");
  return { connection, a, draftA, channel: peers[0]!.channel };
}

it("moves live dictation to the next task without reconnecting, and keeps each phrase in its task", async () => {
  const { connection, a, draftA, channel } = await dictating();
  say(channel, "one", "Fix the side");
  expect(connection.detach()).toBe(true);
  expect(a.callbacks.onState).toHaveBeenLastCalledWith("idle");
  draftA.leave();

  const draftB = composer();
  const b = target("b", draftB);
  connection.attach(b.audio, b.callbacks, b.scope);
  await vi.advanceTimersByTimeAsync(100);
  // First heard after the switch, but spoken before it.
  say(channel, "two", "bar and");
  await settle();
  expect(b.callbacks.onState).toHaveBeenLastCalledWith("listening");
  say(channel, "three", "Add a test ");
  channel.receive({ type: "input_audio_buffer.committed", item_id: "two" });
  say(channel, "two", "bar and header", true);
  say(channel, "one", "Fix the sidebar", true);
  await settle();

  expect(draftB.words).toEqual(["Add a test"]);
  expect(peers).toHaveLength(1);
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(track.stop).not.toHaveBeenCalled();
  expect(b.callbacks.onError).not.toHaveBeenCalled();

  // Back in the first task, its last words are waiting.
  const returned = composer();
  registerComposer(a.scope, returned);
  await vi.advanceTimersByTimeAsync(500);
  expect([...draftA.words, ...returned.words].join(" ")).toBe("Fix the sidebar bar and header");
  connection.stop();
});

it("opens a new connection when OpenAI does not confirm the switch", async () => {
  const { connection, channel } = await dictating();
  channel.silent = true;
  connection.detach();
  const draftB = composer();
  const b = target("b", draftB);
  connection.attach(b.audio, b.callbacks, b.scope);
  await vi.advanceTimersByTimeAsync(3000);
  expect(peers).toHaveLength(2);
  expect(peers[0]!.close).toHaveBeenCalled();
  expect(b.callbacks.onState).toHaveBeenLastCalledWith("listening");
  say(channel, "late", "from the old task ");
  expect(draftB.words).toEqual([]);
  connection.stop();
});

it("never submits the next task for a send command spoken in the last one", async () => {
  const { connection, draftA, channel } = await dictating();
  say(channel, "one", "Kandev, send");
  connection.detach();
  draftA.leave();
  const draftB = composer();
  const b = target("b", draftB);
  connection.attach(b.audio, b.callbacks, b.scope);
  await settle();
  say(channel, "one", "Kandev, send.", true);
  await settle();
  expect(draftA.submit).toHaveBeenCalledOnce();
  expect(draftB.submit).not.toHaveBeenCalled();
  expect(fakeHost.toasts).toHaveLength(1);
  connection.stop();
});

it("finishes in the background when the user lets go and then switches", async () => {
  const { connection, a, draftA, channel } = await dictating();
  say(channel, "one", "Almost do");
  connection.finish();
  expect(connection.release()).toBe(true);
  expect(a.callbacks.onState).toHaveBeenLastCalledWith("idle");
  await settle();
  channel.receive({ type: "input_audio_buffer.committed", item_id: "one" });
  say(channel, "one", "Almost done", true);
  await settle();
  expect(draftA.words.join(" ")).toBe("Almost done");
  expect(a.callbacks.onFinished).toHaveBeenCalledWith({ unsent: true, byCommand: false });
});

it("reuses the connection for the next press, with no microphone attached in between", async () => {
  const { connection } = await dictating();
  connection.stop();
  await settle();
  expect(track.stop).toHaveBeenCalled();
  expect(peers[0]!.replaceTrack).toHaveBeenLastCalledWith(null);
  expect(peers[0]!.close).not.toHaveBeenCalled();

  const draftB = composer();
  const b = target("b", draftB);
  const next = open(b);
  await next.start();
  await settle();
  expect(b.callbacks.onState).toHaveBeenLastCalledWith("listening");
  expect(peers).toHaveLength(1);
  next.stop();
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 1000);
  expect(peers[0]!.close).toHaveBeenCalled();
  expect(peers).toHaveLength(1);
});

it("drops late words of the last run when its connection is reused", async () => {
  const { connection, channel } = await dictating();
  say(channel, "one", "Forget");
  connection.stop();
  await settle();
  const draftB = composer();
  const next = open(target("b", draftB));
  await next.start();
  await settle();
  say(channel, "one", " this please ");
  expect(draftB.words).toEqual([]);
  next.stop();
});

it("does not stay connected when that is off, or after the words to expect change", async () => {
  const first = await dictating();
  first.connection.stop();
  await settle();
  await updateSettings({ vocabulary: ["Zustand"] });
  expect(peers[0]!.close).toHaveBeenCalled();
  await updateSettings({ cloudStayConnected: false });
  const connection = open(target("b", composer()));
  await connection.start();
  await settle();
  connection.stop();
  await settle();
  expect(peers[1]!.close).toHaveBeenCalled();
});

it("stays connected only for the chosen time", async () => {
  await updateSettings({ cloudKeepReady: "1m" });
  const { connection } = await dictating();
  const timers = vi.spyOn(globalThis, "setTimeout");
  connection.stop();
  await settle();
  const expiry = timers.mock.calls.find(([, ms]) => ms !== undefined && ms > 55_000 && ms <= 60_000);
  timers.mockRestore();
  expect(peers[0]!.close).not.toHaveBeenCalled();
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
  (expiry![0] as () => void)();
  now.mockRestore();
  expect(peers[0]!.close).toHaveBeenCalled();
  expect(peers).toHaveLength(1);
});

it("replaces a ready connection that drops, and connects normally if that fails", async () => {
  const { connection } = await dictating();
  connection.stop();
  await settle();
  peers[0]!.channel.dispatchEvent(new Event("close"));
  await settle();
  expect(peers).toHaveLength(2);
  fakeHost.fetchMock.mockImplementation(async () => new Response("{}", { status: 502 }));
  peers[1]!.channel.dispatchEvent(new Event("close"));
  await settle();
  expect(fakeHost.toasts).toEqual([]);
  fakeHost.fetchMock.mockImplementation(async () => new Response("v=0\n"));
  const b = target("b", composer());
  const next = open(b);
  await next.start();
  await settle();
  expect(b.callbacks.onState).toHaveBeenLastCalledWith("listening");
  next.stop();
});

it("moves a conversation only after OpenAI has forgotten the last task", async () => {
  const a = target("a");
  const connection = open(a);
  await connection.start();
  await settle();
  const { channel } = peers[0]!;
  channel.receive({ type: "conversation.item.added", item: { id: "secret" } });
  channel.receive({ type: "response.created", response: { id: "reply" } });
  channel.sent = [];
  expect(connection.detach()).toBe(true);
  const b = target("b");
  connection.attach(b.audio, b.callbacks, b.scope);
  await settle();
  expect(b.callbacks.checkAvailable).toHaveBeenCalledOnce();
  expect(channel.types()).toEqual([
    "response.cancel", "output_audio_buffer.clear", "input_audio_buffer.clear", "conversation.item.delete", "session.update",
  ]);
  expect(b.callbacks.onState).toHaveBeenLastCalledWith("listening");
  expect(peers).toHaveLength(1);
  connection.stop();
  expect(peers[0]!.close).toHaveBeenCalled();
});

it("starts a fresh conversation if anything from the last task might remain", async () => {
  const connection = open(target("a"));
  await connection.start();
  await settle();
  peers[0]!.channel.receive({ type: "conversation.item.added", item: { id: "secret" } });
  peers[0]!.channel.silent = true;
  connection.detach();
  const b = target("b");
  connection.attach(b.audio, b.callbacks, b.scope);
  await vi.advanceTimersByTimeAsync(5000);
  expect(peers).toHaveLength(2);
  expect(b.callbacks.onState).toHaveBeenLastCalledWith("listening");
  connection.stop();
});

it("ends the conversation if the user has no access to the next task", async () => {
  const connection = open(target("a"));
  await connection.start();
  await settle();
  connection.detach();
  const b = target("b", undefined, { checkAvailable: async () => false });
  connection.attach(b.audio, b.callbacks, b.scope);
  await settle();
  expect(b.callbacks.onError).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalled();
});

it("lets a request finish with the agent it was sent to", async () => {
  const a = target("a");
  const connection = open(a);
  await connection.start();
  await settle();
  const { channel } = peers[0]!;
  channel.receive({ type: "input_audio_buffer.committed", item_id: "q" });
  channel.receive({ type: "response.created", response: { id: "r", metadata: { purpose: "x", input_id: "q" } } });
  const purpose = JSON.stringify(channel.sent.at(-1));
  const metadata = JSON.parse(purpose).response.metadata;
  channel.receive({ type: "response.created", response: { id: "r2", metadata } });
  channel.receive({ type: "response.done", response: { id: "r2", status: "completed", metadata, output: [
    { type: "function_call", status: "completed", name: "ask_agent", call_id: "c", arguments: "{\"question\":\"Run the tests\"}" },
  ] } });
  await settle();
  expect(a.callbacks.ask).toHaveBeenCalledOnce();
  connection.detach();
  const b = target("b");
  connection.attach(b.audio, b.callbacks, b.scope);
  await vi.advanceTimersByTimeAsync(3000);
  expect(a.callbacks.ask).toHaveBeenCalledOnce();
  expect(b.callbacks.ask).not.toHaveBeenCalled();
  expect(b.callbacks.onState).toHaveBeenLastCalledWith("listening");
  connection.stop();
});

function recording(engine: "webSpeech" | "whisperWeb", transcribe = vi.fn(async (_blob: Blob) => "")) {
  const options = (words: string[]): DictationOptions => ({
    readConfig: () => ({ engine, language: "en", whisperWebModel: "base", continuous: true }),
    onTranscript: (text) => words.push(text),
    createWhisperClient: () => ({ init: async () => {}, transcribe, dispose() {} }) as never,
  });
  const first: string[] = [];
  const second: string[] = [];
  const late: string[] = [];
  return { controller: new DictationController(options(first)), first, second, late, next: options(second) };
}

it("moves device dictation without closing the microphone", async () => {
  const recorders: EventTarget[] = [];
  vi.stubGlobal("MediaRecorder", Object.assign(class extends EventTarget {
    state = "inactive"; mimeType = "audio/webm";
    constructor() { super(); recorders.push(this); }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob([String(recorders.indexOf(this))]) }));
      this.dispatchEvent(new Event("stop"));
    }
  }, { isTypeSupported: () => true }));
  let release!: (text: string) => void;
  const transcribe = vi.fn(async (_blob: Blob) => "for the new task")
    .mockImplementationOnce(() => new Promise<string>((resolve) => { release = resolve; }));
  const { controller, first, second, late, next } = recording("whisperWeb", transcribe);
  await controller.start();
  expect(controller.park((text) => late.push(text))).toBe(true);
  controller.attach(next);
  await vi.advanceTimersByTimeAsync(10);
  release("for the old task");
  await controller.stop();
  expect([first, late, second]).toEqual([[], ["for the old task"], ["for the new task"]]);
  expect(getUserMedia).toHaveBeenCalledOnce();
  controller.dispose();
});

it("keeps browser speech from before the switch in the task it was spoken in", async () => {
  const sessions: { onresult?: (event: unknown) => void; onend?: () => void }[] = [];
  vi.stubGlobal("SpeechRecognition", class {
    onresult?: (event: unknown) => void;
    onend?: () => void;
    constructor() { sessions.push(this); }
    start() {}
    stop() {}
    abort() {}
  });
  const heard = (text: string) => ({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] });
  const { controller, first, second, late, next } = recording("webSpeech");
  await controller.start();
  controller.park((text) => late.push(text));
  sessions[0]!.onresult?.(heard("old words"));
  sessions[0]!.onend?.();
  await vi.advanceTimersByTimeAsync(1);
  sessions[1]!.onresult?.(heard("between tasks"));
  expect(second).toEqual([]);
  controller.attach(next);
  sessions[1]!.onresult?.(heard("new words"));
  expect([first, late, second]).toEqual([[], ["old words"], ["between tasks", "new words"]]);
  controller.dispose();
});
