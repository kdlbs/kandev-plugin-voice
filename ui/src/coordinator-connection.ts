import { VoiceCosts, type UsageEvent } from "./costs";
import { LiveDraft } from "./live-draft";
import { CoordinatorVoiceTurn } from "./coordinator-turn";
import { mapMicError } from "./errors";
import { host, type NativeVoiceActions, type PluginComposerCapability } from "./host";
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
  | "idle";

type Callbacks = NativeVoiceActions & {
  draft?: PluginComposerCapability;
  onState(state: CoordinatorVoiceState): void;
  onCaption(text: string): void;
  onError(message: string): void;
};

function waitForIce(peer: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      peer.removeEventListener("icegatheringstatechange", check);
      signal.removeEventListener("abort", abort);
    };
    const check = () => {
      if (peer.iceGatheringState !== "complete") return;
      cleanup();
      resolve();
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    peer.addEventListener("icegatheringstatechange", check);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    else check();
  });
}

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

async function signalingError(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as { code?: unknown } | null;
  switch (body?.code) {
    case "openai_key_missing": return t("coordinatorVoiceUnavailable");
    case "openai_key_rejected": return t("coordinatorVoiceKeyRejected");
    case "openai_rate_limited": return t("coordinatorVoiceRateLimited");
    case "openai_quota_exceeded": return t("coordinatorVoiceQuotaExceeded");
    case "openai_model_invalid": return t("coordinatorVoiceModelInvalid");
    case "openai_model_unavailable": return t("coordinatorVoiceModelUnavailable");
    case "openai_offer_rejected": return t("coordinatorVoiceOfferRejected");
    case "openai_unavailable": return t("coordinatorVoiceProviderUnavailable");
  }
  if (response.status === 401 || response.status === 403) return t("coordinatorVoiceRelayAccess");
  if (response.status === 404 || response.status === 503) return t("coordinatorVoiceRelayUnavailable");
  return t("coordinatorVoiceSignalingFailed", { status: response.status });
}

const UPLINK_STATES = new Set<CoordinatorVoiceState>([
  "listening", "waiting", "preparing-reply", "speaking", "playback-blocked",
]);

/** Owns one interactive WebRTC session and all its audio and requests. */
export class CoordinatorVoiceConnection {
  private readonly idleTimeoutMs = IDLE_TIMEOUT_MS[getSettings().idleTimeout];
  private readonly controller = new AbortController();
  private readonly signal = this.controller.signal;
  private peer: RTCPeerConnection | null = null;
  private started = false;
  private microphone: MediaStream | null = null;
  private output: MediaStream | null = null;
  private eventChannel: RTCDataChannel | null = null;
  private turn: CoordinatorVoiceTurn | LiveDraft | undefined;
  private requestMicrophone: (() => void) | undefined;
  private state: CoordinatorVoiceState = "idle";
  private userMuted = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private speaking = false;
  private playbackEpoch = 0;

  private readonly costs: VoiceCosts;

  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly callbacks: Callbacks,
    private readonly scope: { taskId: string; sessionId: string },
    private readonly voice: RealtimeVoice,
    private readonly model: RealtimeModel = "default",
    private readonly spokenReplies = true,
  ) { this.costs = new VoiceCosts(scope, false, model); }

  async start(): Promise<void> {
    if (this.signal.aborted || this.started) return;
    this.started = true;
    let canInterrupt = !this.callbacks.checkAvailable;
    let errorMessage: StringKey = "coordinatorVoiceOfferFailed";
    try {
      if (this.callbacks.checkAvailable) {
        errorMessage = "chatVoiceAccessDenied";
        this.setState("checking-access", 15_000, "chatVoiceAccessTimedOut");
        const available = await untilAborted(this.callbacks.checkAvailable(this.signal), this.signal);
        if (this.signal.aborted) return;
        if (!available) {
          this.fail(t("chatVoiceAccessDenied"));
          return;
        }
        canInterrupt = typeof available === "object" && available.interrupt === true;
        const permission = navigator.userActivation?.isActive ? undefined : await this.microphonePermission();
        if (this.signal.aborted) return;
        if (permission === "denied") {
          this.fail(t("coordinatorVoicePermissionDenied"));
          return;
        }
        const needsGesture = !navigator.userActivation?.isActive && permission !== "granted";
        if (!(await (needsGesture ? this.waitForMicrophoneGesture() : this.openMicrophone())) || this.signal.aborted) return;
        errorMessage = "coordinatorVoiceOfferFailed";
      }
      const peer = new RTCPeerConnection();
      this.peer = peer;
      const { sender } = peer.addTransceiver("audio", { direction: "sendrecv" });
      const channel = peer.createDataChannel("oai-events");
      this.eventChannel = channel;
      let microphoneAttached = false;
      this.audio.addEventListener("playing", () => {
        if (!this.speaking || !this.audio.controls) return;
        this.audio.controls = false;
        this.setState("speaking", 120_000);
      }, { signal: this.signal });
      const send = (event: object) => {
        if (channel.readyState !== "open") throw new Error(t("coordinatorVoiceFailed"));
        channel.send(JSON.stringify(event));
      };
      const listen = async () => {
        const track = this.microphone?.getAudioTracks()[0];
        if (!track) throw new Error(t("errNoMicrophone"));
        if (!microphoneAttached) {
          try {
            await sender.replaceTrack(track);
            microphoneAttached = true;
          } catch {
            throw new Error(t("coordinatorVoiceMicrophoneAttachFailed"));
          }
        }
        if (this.signal.aborted) return;
        this.speaking = false;
        this.audio.controls = false;
        this.setState("listening", this.idleTimeoutMs, null);
      };
      const draft = this.callbacks.draft;
      const turn = draft ? new LiveDraft(draft, this.signal, send, message => this.fail(message))
        : new CoordinatorVoiceTurn({
          onCaption: this.callbacks.onCaption,
          ask: this.callbacks.ask,
          getActivity: this.callbacks.getActivity,
          interrupt: canInterrupt ? this.callbacks.interrupt : undefined,
          send,
          listen,
          stopListening: () => {
            this.setState("processing", 120_000);
          },
          beginNativeWait: () => {
            this.setState("waiting");
          },
          beginReply: () => {
            this.setState("preparing-reply", 120_000);
          },
          play: () => {
            this.speaking = true;
            this.playbackEpoch++;
            this.audio.muted = false;
            this.playAudio();
            this.setState("speaking", 120_000);
          },
          interruptPlayback: () => {
            this.speaking = false;
            this.audio.muted = true;
            this.audio.controls = false;
            this.setState("listening", this.idleTimeoutMs, null);
          },
        }, this.signal, this.voice, this.spokenReplies);
      this.turn = turn;
      const receive = async (event: { type?: unknown }) => {
        try {
          if (turn instanceof LiveDraft) {
            if (event.type === "session.created") {
              await listen();
              if (!this.signal.aborted && this.microphone) turn.monitor(this.microphone);
            } else if (!this.userMuted || event.type === "error") {
              if (event.type === "conversation.item.input_audio_transcription.delta") {
                this.setDeadline(this.idleTimeoutMs, null);
              }
              turn.receive(event);
            }
          } else {
            await turn.receive(event);
          }
        } catch (error) {
          this.fail(error instanceof Error ? error.message : t("coordinatorVoiceFailed"));
        }
      };
      let sessionCreated: object | null = null;
      const initialize = () => {
        if (
          this.signal.aborted ||
          !sessionCreated ||
          peer.connectionState !== "connected" ||
          channel.readyState !== "open"
        ) return;
        const event = sessionCreated;
        sessionCreated = null;
        receive(event);
      };
      channel.addEventListener("open", initialize);
      channel.addEventListener("close", () => this.fail(t("coordinatorVoiceConnectionLost")));
      channel.addEventListener("error", () => this.fail(t("coordinatorVoiceConnectionLost")));
      channel.addEventListener("message", ({ data }) => {
        if (this.signal.aborted || typeof data !== "string") return;
        let event: { type?: unknown; item_id?: unknown } | null;
        try {
          event = JSON.parse(data);
        } catch {
          return;
        }
        if (!event || typeof event !== "object") return;
        if (!draft) this.costs.receive(event as UsageEvent);
        if (this.userMuted && (
          event.type === "input_audio_buffer.speech_started" || event.type === "input_audio_buffer.committed"
        )) {
          turn.discardSpeechInput(event.item_id);
          return;
        }
        // A phrase can start just before the silence deadline. The committed
        // turn installs the processing deadline and resumes listening afterwards.
        if (event.type === "input_audio_buffer.speech_started" && this.state === "listening") {
          clearTimeout(this.timer);
        }
        if (event.type === "session.created" || event.type === "transcription_session.created") {
          event.type = "session.created";
          sessionCreated = event;
          initialize();
        } else {
          receive(event);
        }
      });
      peer.addEventListener("connectionstatechange", () => {
        if (this.signal.aborted) return;
        if (peer.connectionState === "connected") {
          this.setState("initializing", 15_000, "coordinatorVoiceSessionTimedOut");
          initialize();
        } else if (["failed", "disconnected", "closed"].includes(peer.connectionState)) {
          this.fail(t(this.speaking || peer.connectionState === "closed"
            ? "coordinatorVoiceConnectionLost"
            : "coordinatorVoiceTransportFailed"));
        }
      });
      peer.addEventListener("track", ({ track }) => {
        if (draft || !this.spokenReplies || this.signal.aborted || track.kind !== "audio") return;
        this.output ??= new MediaStream();
        this.output.addTrack(track);
        this.audio.srcObject = this.output;
        this.playAudio();
      });

      if (!this.microphone && !(await this.openMicrophone())) return;
      if (this.signal.aborted) return;
      this.setState("preparing", 15_000, "coordinatorVoiceOfferTimedOut");
      const offer = await peer.createOffer();
      if (this.signal.aborted) return;
      await peer.setLocalDescription(offer);
      await waitForIce(peer, this.signal);
      if (this.signal.aborted) return;
      const sdpOffer = peer.localDescription?.sdp;
      if (!sdpOffer) throw new Error();

      errorMessage = "coordinatorVoiceRelayUnreachable";
      this.setState("signaling", 25_000, "coordinatorVoiceSignalingTimedOut");
      const answer = await host().api.fetch("actions/voice.signal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...this.scope, body: { sdp: sdpOffer, model: draft ? DRAFT_MODEL : this.model === "default" ? undefined : this.model } }),
        signal: this.signal,
      });
      if (this.signal.aborted) return;
      if (!answer.ok) {
        this.fail(await signalingError(answer));
        return;
      }

      errorMessage = "coordinatorVoiceAnswerFailed";
      const sdp = (await answer.text()).trim().replace(/\r?\n/g, "\r\n") + "\r\n";
      if (this.signal.aborted) return;
      if (!sdp.startsWith("v=0\r\n")) throw new Error();
      this.setState("connecting", 20_000, "coordinatorVoiceTransportTimedOut");
      await peer.setRemoteDescription({ type: "answer", sdp });
    } catch {
      this.fail(t(errorMessage));
    }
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
    if (this.state === "listening") this.setDeadline(this.idleTimeoutMs, null);
    if (muted) {
      try {
        if (!(this.turn instanceof LiveDraft) || this.eventChannel?.readyState === "open") this.turn?.discardSpeechInput();
      } catch (error) {
        this.fail(error instanceof Error ? error.message : t("coordinatorVoiceFailed"));
      }
    }
  }

  stop(): void {
    if (this.signal.aborted) return;
    this.costs.streaming(false);
    this.controller.abort();
    this.turn = undefined;
    clearTimeout(this.timer);
    this.releaseMicrophone();
    this.eventChannel?.close();
    this.peer?.close();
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
      this.syncMicrophone();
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
    const enabled = !this.userMuted && UPLINK_STATES.has(this.state);
    if (this.callbacks.draft) this.costs.streaming(enabled && this.state === "listening" && !this.signal.aborted);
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
    this.stop();
    this.callbacks.onError(message);
  }
}
