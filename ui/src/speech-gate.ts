/**
 * Keeps what is said while a live connection is still being set up, then
 * plays it into the connection. Skips long silence until it has caught up.
 *
 * SpeechQueue is serialized into an AudioWorklet, so it cannot use anything
 * outside its own body.
 */
export class SpeechQueue {
  capturing = true;
  sending = false;
  blocks: Float32Array[] = [];
  /** Blocks left to play before holding back everything after them. */
  holdAfter: number | undefined;
  private quiet = 0;

  process(input: Float32Array | undefined, output: Float32Array) {
    if (this.capturing && input) {
      this.blocks.push(input.slice());
      // About 30 seconds at 48 kHz.
      if (this.blocks.length > 11250) this.take();
    }
    if (this.sending && this.holdAfter === 0) this.sending = false;
    if (!this.sending) return;
    let block = this.take();
    if (this.blocks.length <= 8) this.quiet = 0;
    while (block && this.blocks.length > 8 && this.holdAfter !== 0) {
      this.quiet = block.some((sample) => Math.abs(sample) > 0.01) ? 0 : this.quiet + 1;
      if (this.quiet <= 75) break;
      block = this.take();
    }
    if (block) output.set(block);
  }

  private take() {
    if (this.holdAfter) this.holdAfter--;
    return this.blocks.shift();
  }

  hold() {
    this.holdAfter = this.blocks.length;
  }

  get held() {
    return this.holdAfter === 0 && !this.sending;
  }

  get drained() {
    return !this.capturing && this.blocks.length === 0;
  }
}

const worklet = () => `
const Queue = ${SpeechQueue.toString()};
registerProcessor("kandev-speech-gate", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = new Queue();
    this.port.onmessage = ({ data }) => {
      if (data === "clear") {
        this.queue.blocks = [];
        if (this.queue.holdAfter) this.queue.holdAfter = 0;
      } else if (data === "hold") {
        this.queue.hold();
        this.holding = true;
      } else Object.assign(this.queue, data);
      this.reported = false;
    };
  }
  process([input], [output]) {
    this.queue.process(input[0], output[0]);
    if (this.queue.drained && !this.reported) {
      this.reported = true;
      this.port.postMessage("drained");
    }
    if (this.holding && this.queue.held) {
      this.holding = false;
      this.port.postMessage("held");
    }
    return true;
  }
});`;

export class SpeechGate {
  private onDrained?: () => void;
  private onHeld?: () => void;

  private constructor(
    private readonly context: AudioContext,
    private readonly node: AudioWorkletNode,
    readonly output: MediaStream,
  ) {
    node.port.onmessage = ({ data }) => (data === "held" ? this.onHeld?.() : this.onDrained?.());
  }

  /** Resolves to undefined where unsupported; callers then use the raw microphone. */
  static async open(stream: MediaStream): Promise<SpeechGate | undefined> {
    if (typeof AudioContext === "undefined" || typeof AudioWorkletNode === "undefined") return;
    let context: AudioContext | undefined;
    const url = URL.createObjectURL(new Blob([worklet()], { type: "text/javascript" }));
    try {
      context = new AudioContext();
      await context.audioWorklet.addModule(url);
      // Without a user gesture the context stays suspended and would send silence.
      void context.resume();
      if (context.state !== "running") await new Promise((resolve) => setTimeout(resolve, 100));
      if (context.state !== "running") throw new Error("suspended");
      const node = new AudioWorkletNode(context, "kandev-speech-gate", {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit",
      });
      const destination = context.createMediaStreamDestination();
      context.createMediaStreamSource(stream).connect(node).connect(destination);
      return new SpeechGate(context, node, destination.stream);
    } catch {
      void context?.close().catch(() => {});
      return undefined;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  send() {
    this.node.port.postMessage({ sending: true, holdAfter: undefined });
  }

  /** Lets out what was said so far, then keeps the rest until send(). */
  hold(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 10_000);
      this.onHeld = () => {
        clearTimeout(timer);
        resolve();
      };
      this.node.port.postMessage("hold");
    });
  }

  capture(capturing: boolean) {
    this.node.port.postMessage({ capturing });
  }

  clear() {
    this.node.port.postMessage("clear");
  }

  /** Stops capturing and waits until everything captured has been played out. */
  async drain(timeoutMs: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.onDrained = () => {
        clearTimeout(timer);
        resolve();
      };
      this.capture(false);
    });
    this.onDrained = undefined;
  }

  close() {
    this.output.getTracks().forEach((track) => track.stop());
    void this.context.close().catch(() => {});
  }
}
