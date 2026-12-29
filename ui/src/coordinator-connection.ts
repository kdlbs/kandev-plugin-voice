import { VoiceCosts, type UsageEvent } from "./costs";
import { LiveDraft } from "./live-draft";
import { SpeechGate } from "./speech-gate";
import { CoordinatorVoiceTurn } from "./coordinator-turn";
import { mapMicError } from "./errors";
import { deliverLate } from "./held-text";
import type { NativeVoiceActions, PluginComposerCapability } from "./host";
import { LinkError, RealtimeLink, type LinkEvent, type LinkStage } from "./realtime-link";
import { expectWarmLink, keepLinkReady, takeWarmLink, transcriptionHints } from "./warm-link";
import { t, type StringKey } from "./strings";
import { DRAFT_MODEL, getSettings, IDLE_TIMEOUT_MS, type RealtimeModel, type RealtimeVoice } from "./settings";

export type CoordinatorVoiceState =
  | "checking-access"
  | "awaiting-microphone"
  | "requesting"
  | "preparing"
  | "signaling"
  | "connecting"
  | "initializing"
  | "listening"
  | "processing"
  | "waiting"
  | "preparing-reply"
  | "speaking"
  | "playback-blocked"
  | "finishing"
  | "switching"
  | "idle";

// Keep listening briefly after release: people let go on their last syllable,
// and audio takes a moment to reach the provider before it can be committed.
const RELEASE_TAIL_MS = 200;
const UPLINK_SETTLE_MS = 150;
// A connection that keeps dropping is an error, not something to hide.
const RECOVERY_INTERVAL_MS = 30_000;

export type VoiceCallbacks = NativeVoiceActions & {
  draft?: PluginComposerCapability;
  /** The microphone started or stopped collecting speech for this run. */
  onMicrophone?(live: boolean): void;
  /** Dictation ended on request with everything inserted. */
  onFinished?(result: { unsent: boolean; byCommand: boolean }): void;
  onState(state: CoordinatorVoiceState): void;
  onCaption(text: string): void;
  onError(message: string): void;
};

function untilAborted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      resolve(undefined);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    operation.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

const STAGE_LIMIT: Record<LinkStage, [number, StringKey]> = {
  preparing: [15_000, "coordinatorVoiceOfferTimedOut"],
  signaling: [25_000, "coordinatorVoiceSignalingTimedOut"],
  connecting: [20_000, "coordinatorVoiceTransportTimedOut"],
  initializing: [15_000, "coordinatorVoiceSessionTimedOut"],
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Between two tasks nobody is listening to the connection. */
const DETACHED: VoiceCallbacks = {
  ask: async () => ({ status: "unavailable" }),
  onState() {},
  onCaption() {},
  onError() {},
};

const UPLINK_STATES = new Set<CoordinatorVoiceState>([
  "listening", "waiting", "preparing-reply", "speaking", "playback-blocked",
]);

/** Owns one run: the microphone, the current task's turn, and a link to OpenAI. */
export class CoordinatorVoiceConnection {
  private readonly idleTimeoutMs: number | undefined;
  private readonly isDraft: boolean;
  private readonly controller = new AbortController();
  private readonly signal = this.controller.signal;
  private started = false;
  private link: RealtimeLink | undefined;
  private linkKey = "";
  private microphone: MediaStream | null = null;
  private output: MediaStream | null = null;
  private audioEvents = new AbortController();
  /** What belongs to one task. Moving to another task ends it, not the link. */
  private segment = new AbortController();
  private turn: CoordinatorVoiceTurn | LiveDraft | undefined;
  /** Phrases from earlier tasks that are still being transcribed. */
  private readonly draining = new Set<LiveDraft>();
  private leaving: LiveDraft | undefined;
  private moving: Promise<boolean> = Promise.resolve(true);
  private generation = 0;
  private recoveredAt = Number.NEGATIVE_INFINITY;
  private onEnded: (() => void) | undefined;
  private canInterrupt = false;
  private requestMicrophone: (() => void) | undefined;
  private state: CoordinatorVoiceState = "idle";
  private userMuted = false;
  /** Push-to-talk between two presses. Unlike mute, it keeps what was said. */
  private paused = false;
  private gate: SpeechGate | undefined;
  private microphoneLive = false;
  private finishing: { byCommand: boolean } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private speaking = false;
  private playbackEpoch = 0;
  private costs: VoiceCosts;

  constructor(
    private audio: HTMLAudioElement,
    private callbacks: VoiceCallbacks,
    private scope: { taskId: string; sessionId: string },
    private readonly voice: RealtimeVoice,
    private readonly model: RealtimeModel = "default",
    private readonly spokenReplies = true,
  ) {
    this.isDraft = !!callbacks.draft;
    this.costs = new VoiceCosts(scope, false, model);
    const settings = getSettings();
    this.idleTimeoutMs = IDLE_TIMEOUT_MS[this.isDraft ? settings.cloudIdleTimeout : settings.agentIdleTimeout];
    this.watchAudio();
  }

  async start(): Promise<void> {
    if (this.signal.aborted || this.started) return;
    this.started = true;
    this.canInterrupt = !this.callbacks.checkAvailable;
    if (this.callbacks.checkAvailable) {
      try {
        // Dictation never reads the agent's replies. Signaling checks access itself.
        if (!this.isDraft && !(await this.checkAccess())) return;
        const permission = navigator.userActivation?.isActive ? undefined : await this.microphonePermission();
        if (this.signal.aborted) return;
        if (permission === "denied") {
          this.fail(t("coordinatorVoicePermissionDenied"));
          return;
        }
        const needsGesture = !navigator.userActivation?.isActive && permission !== "granted";
        if (!(await (needsGesture ? this.waitForMicrophoneGesture() : this.openMicrophone())) || this.signal.aborted) return;
      } catch {
        this.fail(t("chatVoiceAccessDenied"));
        return;
      }
    } else if (!(await this.openMicrophone())) return;
    await this.connect();
  }

  private async checkAccess(): Promise<boolean> {
    const { callbacks } = this;
    if (!callbacks.checkAvailable) return true;
    this.setState(this.state === "switching" ? "switching" : "checking-access", 15_000, "chatVoiceAccessTimedOut");
    const available = await untilAborted(callbacks.checkAvailable(this.signal), this.signal).catch(() => false);
    if (this.signal.aborted || callbacks !== this.callbacks) return false;
    if (!available) {
      this.fail(t("chatVoiceAccessDenied"));
      return false;
    }
    this.canInterrupt = typeof available === "object" && available.interrupt === true;
    return true;
  }

  /** Uses the connection that is ready, or opens one. */
  private async connect(): Promise<void> {
    if (this.signal.aborted) return;
    this.link?.close();
    this.link = undefined;
    try {
      const hints = this.isDraft ? transcriptionHints() : undefined;
      this.linkKey = JSON.stringify(hints) ?? "";
      const ready = this.isDraft ? await takeWarmLink(this.signal) : undefined;
      if (this.signal.aborted) {
        ready?.close();
        return;
      }
      const link = ready ?? new RealtimeLink();
      this.link = link;
      link.owner = {
        onStage: (stage) => this.setState(stage, ...STAGE_LIMIT[stage]),
        onReady: (created) => {
          if (!this.isDraft) this.costs.receive(created as UsageEvent);
          void this.begin();
        },
        onEvent: (event) => this.route(link, event),
        onLost: (reason) => this.recover(reason),
        onTrack: (track) => {
          if (this.isDraft || !this.spokenReplies) return;
          this.output ??= new MediaStream();
          this.output.addTrack(track);
          this.audio.srcObject = this.output;
          this.playAudio();
        },
      };
      if (ready) {
        await this.begin();
        return;
      }
      const model = this.isDraft ? DRAFT_MODEL : this.model === "default" ? undefined : this.model;
      await link.negotiate({ scope: this.scope, model, hints }, this.signal);
    } catch (error) {
      this.fail(error instanceof LinkError ? error.message : t("coordinatorVoiceOfferFailed"));
    }
  }

  /** Starts working for the current task over a link that is ready. */
  private async begin(): Promise<void> {
    if (this.signal.aborted || !this.link) return;
    const { link, callbacks, segment } = this;
    const signal = AbortSignal.any([this.signal, segment.signal]);
    const send = (event: object) => {
      if (!signal.aborted) link.send(event);
    };
    try {
      if (this.isDraft && callbacks.draft) {
        const turn = new LiveDraft(callbacks.draft, signal, send, (message) => {
          if (this.turn === turn) this.fail(message);
        }, () => this.finish(true));
        this.turn = turn;
        await this.listen(link);
        const stream = this.gate?.output ?? this.microphone;
        if (!signal.aborted && stream) turn.monitor(stream);
        return;
      }
      const only = <A extends unknown[]>(run: (...args: A) => void) => (...args: A) => {
        if (!signal.aborted) run(...args);
      };
      const turn = new CoordinatorVoiceTurn({
        onCaption: only((text: string) => callbacks.onCaption(text)),
        ask: callbacks.ask,
        getActivity: callbacks.getActivity,
        interrupt: this.canInterrupt ? callbacks.interrupt : undefined,
        send,
        listen: () => (signal.aborted ? undefined : this.listen(link)),
        stopListening: only(() => this.setState("processing", 120_000)),
        beginNativeWait: only(() => this.setState("waiting")),
        beginReply: only(() => this.setState("preparing-reply", 120_000)),
        play: only(() => {
          this.speaking = true;
          this.playbackEpoch++;
          this.audio.muted = false;
          this.playAudio();
          this.setState("speaking", 120_000);
        }),
        interruptPlayback: only(() => {
          this.speaking = false;
          this.audio.muted = true;
          this.audio.controls = false;
          this.setState("listening", this.idleTimeoutMs, null);
        }),
      }, signal, this.voice, this.spokenReplies);
      this.turn = turn;
      await turn.receive({ type: "session.created" });
    } catch (error) {
      if (!signal.aborted) this.fail(error instanceof Error ? error.message : t("coordinatorVoiceFailed"));
    }
  }

  private async listen(link: RealtimeLink): Promise<void> {
    const { segment } = this;
    const track = (this.gate?.output ?? this.microphone)?.getAudioTracks()[0];
    if (!track) throw new Error(t("errNoMicrophone"));
    await link.attach(track).catch(() => {
      throw new Error(t("coordinatorVoiceMicrophoneAttachFailed"));
    });
    if (this.signal.aborted || segment.signal.aborted) return;
    this.speaking = false;
    this.audio.controls = false;
    this.setState("listening", this.idleTimeoutMs, null);
    this.gate?.send();
    if (!this.paused && !this.userMuted) this.setMicrophoneLive(true);
    if (this.finishing) void this.completeFinish(this.finishing);
  }

  private route(link: RealtimeLink, event: LinkEvent): void {
    if (this.signal.aborted) return;
    for (const earlier of this.draining) {
      if (earlier.owns(event.item_id)) return earlier.receive(event);
    }
    if (!this.isDraft) this.costs.receive(event as UsageEvent);
    if (link.isRetired(event.item_id)) return;
    // Until the line is drawn, unknown audio can only be from before it.
    if (this.leaving) return this.leaving.receive(event);
    const { turn } = this;
    if (!turn) return;
    try {
      if (this.userMuted && (
        event.type === "input_audio_buffer.speech_started" || event.type === "input_audio_buffer.committed"
      )) {
        turn.discardSpeechInput(event.item_id);
        return;
      }
      // A phrase can start just before the silence deadline. The committed
      // turn installs the processing deadline and resumes listening afterwards.
      if (event.type === "input_audio_buffer.speech_started" && this.state === "listening") clearTimeout(this.timer);
      if (turn instanceof LiveDraft) {
        if (this.userMuted && event.type !== "error") return;
        if (this.state === "listening" && event.type === "conversation.item.input_audio_transcription.delta") {
          this.setDeadline(this.idleTimeoutMs, null);
        }
        turn.receive(event);
        return;
      }
      void turn.receive(event).catch((error: unknown) => {
        if (this.turn === turn) this.fail(error instanceof Error ? error.message : t("coordinatorVoiceFailed"));
      });
    } catch (error) {
      this.fail(error instanceof Error ? error.message : t("coordinatorVoiceFailed"));
    }
  }

  /** The connection dropped. Dictation can continue, because speech is buffered. */
  private recover(reason: StringKey): void {
    if (this.signal.aborted) return;
    for (const earlier of this.draining) earlier.salvageAll();
    const { turn } = this;
    if (this.state === "finishing" && turn instanceof LiveDraft) {
      turn.salvageAll();
      return;
    }
    // While moving, attach() notices that the link is gone and opens another.
    if (this.state === "switching") return;
    const now = performance.now();
    if (!(turn instanceof LiveDraft) || !this.gate || this.state !== "listening" || now - this.recoveredAt < RECOVERY_INTERVAL_MS) {
      this.fail(t(this.speaking ? "coordinatorVoiceConnectionLost" : reason));
      return;
    }
    this.recoveredAt = now;
    turn.salvageAll();
    this.turn = undefined;
    this.segment.abort();
    this.segment = new AbortController();
    void this.gate.hold();
    void this.connect();
  }

  /**
   * Lets go of the current task but stays connected, so attach() can continue
   * in the next one. Returns false if this run cannot be moved.
   */
  detach(): boolean {
    if (this.signal.aborted || this.finishing || !this.link?.open) return false;
    const switching = this.state === "switching";
    if (!switching && (this.isDraft ? this.state !== "listening" : !UPLINK_STATES.has(this.state) && this.state !== "processing")) {
      return false;
    }
    const previous = this.callbacks;
    this.generation++;
    this.callbacks = DETACHED;
    // Speech from a task that never got ready must not reach the next one.
    if (switching && !this.turn) this.gate?.clear();
    else this.moving = this.isDraft ? this.leaveDraft(this.link) : this.leaveConversation(this.link);
    this.setState("switching");
    previous.onCaption("");
    previous.onState("idle");
    return true;
  }

  private async leaveDraft(link: RealtimeLink): Promise<boolean> {
    const { turn, segment, scope, gate } = this;
    this.turn = undefined;
    this.segment = new AbortController();
    if (!(turn instanceof LiveDraft)) return false;
    turn.leave((text) => deliverLate(scope, text));
    this.draining.add(turn);
    this.leaving = turn;
    await gate?.hold();
    await wait(UPLINK_SETTLE_MS);
    if (this.signal.aborted) return false;
    void turn.finish().finally(() => {
      this.draining.delete(turn);
      segment.abort();
    });
    const separated = await link.separate();
    if (this.leaving === turn) this.leaving = undefined;
    return separated;
  }

  private async leaveConversation(link: RealtimeLink): Promise<boolean> {
    // The agent keeps working on what it was already asked. Its answer is in
    // that task's chat, and is not read out in another task.
    this.segment.abort();
    this.segment = new AbortController();
    this.turn = undefined;
    this.speaking = false;
    this.audio.muted = true;
    this.audio.controls = false;
    await wait(UPLINK_SETTLE_MS);
    return !this.signal.aborted && link.forget();
  }

  /** Continues in another task. */
  attach(audio: HTMLAudioElement, callbacks: VoiceCallbacks, scope: { taskId: string; sessionId: string }): void {
    if (this.signal.aborted) return;
    const generation = ++this.generation;
    this.callbacks = callbacks;
    this.scope = scope;
    if (audio !== this.audio) {
      const source = this.audio.srcObject;
      this.audio.pause();
      this.audio.srcObject = null;
      this.audio = audio;
      if (source) audio.srcObject = source;
      this.watchAudio();
    }
    this.setState("switching", 20_000);
    if (this.microphoneLive) callbacks.onMicrophone?.(true);
    void (async () => {
      const current = () => !this.signal.aborted && generation === this.generation;
      const [allowed, separated] = await Promise.all([this.isDraft || this.checkAccess(), this.moving]);
      if (!current() || !allowed) return;
      this.costs = this.costs.forScope(scope);
      if (separated && this.link?.open) await this.begin();
      else await this.connect();
    })();
  }

  /**
   * The user moved on while the last words were still being transcribed.
   * Completes in the background; nothing else has to wait for it.
   */
  release(): boolean {
    if (this.signal.aborted || !this.finishing) return false;
    const { callbacks: previous, scope } = this;
    this.callbacks = { ...DETACHED, onFinished: previous.onFinished?.bind(previous) };
    if (this.turn instanceof LiveDraft) this.turn.leave((text) => deliverLate(scope, text));
    expectWarmLink(new Promise((resolve) => { this.onEnded = resolve; }));
    previous.onState("idle");
    return true;
  }

  private watchAudio(): void {
    this.audioEvents.abort();
    this.audioEvents = new AbortController();
    this.audio.addEventListener("playing", () => {
      if (this.signal.aborted || !this.speaking || !this.audio.controls) return;
      this.audio.controls = false;
      this.setState("speaking", 120_000);
    }, { signal: this.audioEvents.signal });
  }

  enableMicrophone(): void {
    this.requestMicrophone?.();
  }

  private async microphonePermission(): Promise<PermissionState | undefined> {
    try {
      const query = navigator.permissions?.query({ name: "microphone" as PermissionName });
      return query ? (await untilAborted(query, this.signal))?.state : undefined;
    } catch {
      // Not all browsers expose microphone permissions through this API.
      return undefined;
    }
  }

  private waitForMicrophoneGesture(): Promise<boolean> {
    return new Promise((resolve) => {
      const clear = () => {
        this.requestMicrophone = undefined;
        this.signal.removeEventListener("abort", abort);
      };
      const abort = () => {
        clear();
        resolve(false);
      };
      this.requestMicrophone = () => {
        clear();
        // Call getUserMedia in the button's event, after the asynchronous access check.
        void this.openMicrophone().then((available) => resolve(Boolean(available)));
      };
      this.signal.addEventListener("abort", abort, { once: true });
      this.setState("awaiting-microphone", 60_000, "chatVoiceEnableTimedOut");
    });
  }

  private openMicrophone(): Promise<boolean | undefined> {
    this.setState("requesting", 30_000, "coordinatorVoicePermissionTimedOut");
    return untilAborted(this.captureMicrophone(), this.signal);
  }

  setMuted(muted: boolean): void {
    if (this.signal.aborted || this.userMuted === muted) return;
    this.userMuted = muted;
    this.syncMicrophone();
    if (muted) this.gate?.clear();
    if (this.state === "listening") this.setDeadline(this.idleTimeoutMs, null);
    if (muted) {
      try {
        if (!(this.turn instanceof LiveDraft) || this.link?.open) this.turn?.discardSpeechInput();
      } catch (error) {
        this.fail(error instanceof Error ? error.message : t("coordinatorVoiceFailed"));
      }
    }
  }

  get isPaused() {
    return this.paused;
  }

  /** Push-to-talk for conversations. Silence then ends the utterance normally. */
  setPaused(paused: boolean): void {
    if (this.signal.aborted || this.paused === paused) return;
    this.paused = paused;
    this.syncMicrophone();
    if (this.state === "listening") this.setDeadline(this.idleTimeoutMs, null);
    if (paused || UPLINK_STATES.has(this.state)) this.setMicrophoneLive(!paused);
  }

  /** Ends dictation without losing words that are still on their way. */
  finish(byCommand = false): void {
    if (this.signal.aborted || this.finishing) return;
    // Nothing was recorded unless speech is buffered or already streaming.
    if (!this.isDraft || !this.microphone || (this.state !== "listening" && !this.gate)) {
      this.stop();
      return;
    }
    const finishing = { byCommand };
    this.finishing = finishing;
    this.setMicrophoneLive(false);
    if (this.state === "listening") {
      void this.completeFinish(finishing);
      return;
    }
    // Still connecting. Stop recording now and finish once connected.
    setTimeout(() => {
      if (this.finishing === finishing) this.gate?.capture(false);
    }, RELEASE_TAIL_MS);
  }

  /** Continues the same run if the user talks again while it is finishing. */
  resume(): boolean {
    if (this.signal.aborted || !this.finishing) return false;
    this.finishing = undefined;
    this.gate?.capture(true);
    if (this.turn instanceof LiveDraft) this.turn.resume();
    if (this.state === "finishing") this.setState("listening", this.idleTimeoutMs, null);
    this.setMicrophoneLive(true);
    return true;
  }

  private async completeFinish(finishing: { byCommand: boolean }): Promise<void> {
    const current = () => !this.signal.aborted && this.finishing === finishing;
    this.setState("finishing", 45_000, null);
    await wait(RELEASE_TAIL_MS);
    if (!current()) return;
    if (this.gate) await this.gate.drain(30_000);
    else this.microphone?.getAudioTracks().forEach((track) => { track.enabled = false; });
    if (!current()) return;
    await wait(UPLINK_SETTLE_MS);
    if (!current() || !(this.turn instanceof LiveDraft)) return;
    const draft = this.turn;
    await draft.finish();
    if (!current()) return;
    const { onFinished } = this.callbacks;
    this.stop();
    onFinished?.({ unsent: draft.hasUnsentText, byCommand: finishing.byCommand });
  }

  private setMicrophoneLive(live: boolean): void {
    if (this.microphoneLive === live) return;
    this.microphoneLive = live;
    this.callbacks.onMicrophone?.(live);
  }

  stop(): void {
    this.end(this.isDraft);
  }

  private end(keepLink: boolean): void {
    if (this.signal.aborted) return;
    // Words from a task the user already left are not theirs to discard here.
    for (const earlier of this.draining) earlier.salvageAll();
    this.draining.clear();
    this.setMicrophoneLive(false);
    this.costs.streaming(false);
    this.controller.abort();
    this.audioEvents.abort();
    this.turn = undefined;
    clearTimeout(this.timer);
    if (this.link && keepLink) keepLinkReady(this.link, this.linkKey, this.scope);
    else this.link?.close();
    this.link = undefined;
    this.onEnded?.();
    this.releaseMicrophone();
    this.gate?.close();
    this.gate = undefined;
    this.audio.pause();
    this.audio.controls = false;
    this.audio.muted = false;
    this.audio.srcObject = null;
    this.output?.getTracks().forEach((track) => track.stop());
    this.callbacks.onCaption("");
    this.callbacks.onState("idle");
  }

  private async captureMicrophone(): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true },
      });
      if (this.signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      this.microphone = stream;
      if (this.isDraft) {
        const gate = await SpeechGate.open(stream);
        if (this.signal.aborted) {
          gate?.close();
          stream.getTracks().forEach((track) => track.stop());
          return false;
        }
        this.gate = gate;
      }
      this.syncMicrophone();
      // Buffered from here on, so the user can already speak.
      if (this.gate && !this.userMuted) this.setMicrophoneLive(true);
      return true;
    } catch (error) {
      const micError = mapMicError(error);
      const name = typeof error === "object" && error !== null && "name" in error ? error.name : undefined;
      const message = name === "NotSupportedError" ? t("coordinatorVoiceMicrophoneUnsupported")
        : name === "NotReadableError" || name === "AbortError" ? t("coordinatorVoiceMicrophoneBusy")
        : name === "NotFoundError" || name === "OverconstrainedError" ? t("coordinatorVoiceMicrophoneMissing")
        : micError.code === "permission-denied" ? t("coordinatorVoicePermissionDenied")
        : micError.message;
      this.fail(message);
      return false;
    }
  }

  private syncMicrophone(): void {
    // With a buffer the microphone is useful before the connection is.
    const enabled = !this.userMuted && !this.paused &&
      (!!this.gate || this.state === "finishing" || UPLINK_STATES.has(this.state));
    if (this.isDraft) {
      this.costs.streaming(enabled && (this.state === "listening" || this.state === "finishing") && !this.signal.aborted);
    }
    this.microphone?.getAudioTracks().forEach((track) => { track.enabled = enabled; });
  }

  private releaseMicrophone(): void {
    this.microphone?.getTracks().forEach((track) => track.stop());
    this.microphone = null;
  }

  private playAudio(): void {
    if (!this.speaking || !this.audio.srcObject) return;
    const epoch = this.playbackEpoch;
    void this.audio.play().catch(() => {
      if (this.signal.aborted || !this.speaking || this.playbackEpoch !== epoch) return;
      this.audio.controls = true;
      this.setState("playback-blocked", 120_000);
    });
  }

  private setState(
    state: CoordinatorVoiceState,
    timeout?: number,
    timeoutMessage: StringKey | null = "coordinatorVoiceTimedOut",
  ): void {
    this.state = state;
    this.syncMicrophone();
    this.setDeadline(timeout, timeoutMessage);
    this.callbacks.onState(state);
  }

  private setDeadline(timeout: number | undefined, timeoutMessage: StringKey | null): void {
    clearTimeout(this.timer);
    if (timeout === undefined || (this.state === "listening" && this.userMuted)) return;
    this.timer = setTimeout(() => {
      if (timeoutMessage) this.fail(t(timeoutMessage));
      else this.stop();
    }, timeout);
  }

  private fail(message: string): void {
    if (this.signal.aborted) return;
    if (this.turn instanceof LiveDraft && this.callbacks.draft === undefined) this.turn.salvageAll();
    const { onError } = this.callbacks;
    this.end(false);
    onError(message);
  }
}
