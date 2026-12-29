import { host } from "./host";
import { t, type StringKey } from "./strings";

export type LinkStage = "preparing" | "signaling" | "connecting" | "initializing";
export type LinkEvent = {
  type?: unknown;
  item_id?: unknown;
  item?: { id?: unknown };
  response?: { id?: unknown };
  error?: { code?: unknown };
};
export type LinkRequest = {
  scope: { taskId: string; sessionId: string };
  model?: string;
  hints?: object;
};
export type LinkOwner = {
  onStage?(stage: LinkStage): void;
  onReady?(created: LinkEvent): void;
  onEvent?(event: LinkEvent): void;
  onLost?(reason: StringKey): void;
  onTrack?(track: MediaStreamTrack): void;
};

const ACKNOWLEDGE_MS = 2000;

/** Set up failed in a way the user can act on. */
export class LinkError extends Error {}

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

/**
 * One WebRTC connection to OpenAI. It outlives a single run: dictation keeps
 * it open between presses, and both live modes carry it from task to task.
 * Whoever currently uses it is its `owner`.
 */
export class RealtimeLink {
  owner: LinkOwner = {};
  ready = false;
  readonly openedAt = Date.now();
  private closed = false;
  private readonly peer = new RTCPeerConnection();
  private readonly sender: RTCRtpSender;
  private readonly channel: RTCDataChannel;
  private track: MediaStreamTrack | null = null;
  private created: LinkEvent | undefined;
  /** Audio items seen so far, and those an earlier run or task owned. */
  private readonly seen = new Set<string>();
  private readonly retired = new Set<string>();
  /** What the provider still remembers of the conversation. */
  private readonly items = new Set<string>();
  private readonly responses = new Set<string>();
  private readonly watchers = new Set<(event: LinkEvent) => void>();

  constructor() {
    const { peer } = this;
    this.sender = peer.addTransceiver("audio", { direction: "sendrecv" }).sender;
    const channel = peer.createDataChannel("oai-events");
    this.channel = channel;
    channel.addEventListener("open", () => this.initialize());
    channel.addEventListener("close", () => this.lose("coordinatorVoiceConnectionLost"));
    channel.addEventListener("error", () => this.lose("coordinatorVoiceConnectionLost"));
    channel.addEventListener("message", ({ data }) => this.receive(data));
    peer.addEventListener("connectionstatechange", () => {
      if (this.closed) return;
      if (peer.connectionState === "connected") {
        if (!this.ready) this.owner.onStage?.("initializing");
        this.initialize();
      } else if (["failed", "disconnected", "closed"].includes(peer.connectionState)) {
        this.lose(peer.connectionState === "closed" ? "coordinatorVoiceConnectionLost" : "coordinatorVoiceTransportFailed");
      }
    });
    peer.addEventListener("track", ({ track }) => {
      if (!this.closed && track.kind === "audio") this.owner.onTrack?.(track);
    });
  }

  get open() {
    return this.ready && !this.closed && this.channel.readyState === "open";
  }

  async negotiate(request: LinkRequest, signal: AbortSignal): Promise<void> {
    const { peer } = this;
    let failure: StringKey = "coordinatorVoiceOfferFailed";
    try {
      this.owner.onStage?.("preparing");
      const offer = await peer.createOffer();
      if (signal.aborted) return;
      await peer.setLocalDescription(offer);
      await waitForIce(peer, signal);
      if (signal.aborted) return;
      const sdpOffer = peer.localDescription?.sdp;
      if (!sdpOffer) throw new Error();

      failure = "coordinatorVoiceRelayUnreachable";
      this.owner.onStage?.("signaling");
      const { scope, model, hints } = request;
      const answer = await host().api.fetch("actions/voice.signal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...scope, body: { sdp: sdpOffer, model, hints } }),
        signal,
      });
      if (signal.aborted) return;
      if (!answer.ok) throw new LinkError(await signalingError(answer));

      failure = "coordinatorVoiceAnswerFailed";
      const sdp = (await answer.text()).trim().replace(/\r?\n/g, "\r\n") + "\r\n";
      if (signal.aborted) return;
      if (!sdp.startsWith("v=0\r\n")) throw new Error();
      this.owner.onStage?.("connecting");
      await peer.setRemoteDescription({ type: "answer", sdp });
    } catch (error) {
      if (signal.aborted) return;
      throw error instanceof LinkError ? error : new LinkError(t(failure));
    }
  }

  private initialize() {
    if (this.ready || !this.created || this.peer.connectionState !== "connected" || this.channel.readyState !== "open") return;
    this.ready = true;
    this.owner.onReady?.(this.created);
  }

  private receive(data: unknown) {
    if (this.closed || typeof data !== "string") return;
    let event: LinkEvent | null;
    try {
      event = JSON.parse(data) as LinkEvent | null;
    } catch {
      return;
    }
    if (!event || typeof event !== "object") return;
    if (event.type === "session.created" || event.type === "transcription_session.created") {
      event.type = "session.created";
      this.created = event;
      this.initialize();
      return;
    }
    this.remember(event);
    for (const watch of [...this.watchers]) watch(event);
    this.owner.onEvent?.(event);
  }

  private remember({ type, item_id: itemId, item, response }: LinkEvent) {
    if (type === "conversation.item.deleted") {
      if (typeof itemId === "string") this.items.delete(itemId);
      return;
    }
    if (typeof itemId === "string" && itemId) this.seen.add(itemId);
    if ((type === "conversation.item.added" || type === "conversation.item.created") && typeof item?.id === "string") {
      this.items.add(item.id);
    }
    if (typeof response?.id !== "string") return;
    if (type === "response.created") this.responses.add(response.id);
    if (type === "response.done") this.responses.delete(response.id);
  }

  /** Whether this audio belongs to an earlier run or task. */
  isRetired(itemId: unknown) {
    return typeof itemId === "string" && this.retired.has(itemId);
  }

  send(event: object) {
    if (this.closed || this.channel.readyState !== "open") throw new Error(t("coordinatorVoiceFailed"));
    this.channel.send(JSON.stringify(event));
  }

  async attach(track: MediaStreamTrack | null) {
    if (this.track === track) return;
    await this.sender.replaceTrack(track);
    this.track = track;
  }

  private waitUntil(done: (event?: LinkEvent) => boolean, act: () => void): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = (result: boolean) => {
        clearTimeout(timer);
        this.watchers.delete(watch);
        resolve(result);
      };
      const watch = (event: LinkEvent) => {
        if (done(event)) finish(true);
      };
      const timer = setTimeout(() => finish(false), ACKNOWLEDGE_MS);
      this.watchers.add(watch);
      try {
        act();
        if (done()) finish(true);
      } catch {
        finish(false);
      }
    });
  }

  /**
   * Draws a line: every audio item from before it is retired. OpenAI answers
   * in order, so once it confirms, the next new item can only be new speech.
   */
  async separate(): Promise<boolean> {
    const confirmed = await this.waitUntil(
      (event) => event?.type === "input_audio_buffer.cleared",
      () => this.send({ type: "input_audio_buffer.clear" }),
    );
    if (confirmed) for (const id of this.seen) this.retired.add(id);
    return confirmed && !this.closed;
  }

  /** Makes the provider forget the conversation. False if anything may remain. */
  async forget(): Promise<boolean> {
    if (this.responses.size) {
      const stopped = await this.waitUntil(() => !this.responses.size, () => {
        for (const id of this.responses) this.send({ type: "response.cancel", response_id: id });
      });
      if (!stopped) return false;
    }
    try {
      this.send({ type: "output_audio_buffer.clear" });
    } catch {
      return false;
    }
    if (!(await this.separate())) return false;
    const removed = await this.waitUntil(() => !this.items.size, () => {
      for (const id of this.items) this.send({ type: "conversation.item.delete", item_id: id });
    });
    return removed && !this.items.size && !this.responses.size && !this.closed;
  }

  private lose(reason: StringKey) {
    if (this.closed) return;
    const { owner } = this;
    this.close();
    owner.onLost?.(reason);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.owner = {};
    this.channel.close();
    this.peer.close();
  }
}
