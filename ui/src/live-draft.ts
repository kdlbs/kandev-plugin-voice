import type { PluginComposerCapability } from "./host";
import { t } from "./strings";

const transcriptEvent = "conversation.item.input_audio_transcription.";
const commands = ["kandev send", "kandev send message", "kandev envia", "kandev enviar"];

function normalizeCommand(text: string) {
  return text.toLowerCase().replace(/[,.:!?\s-]+/g, " ").trim().replace(/^kan dev\b/, "kandev");
}

export function isSendCommand(text: string) {
  return commands.includes(normalizeCommand(text));
}

type Phrase = { text: string; inserted: string; committed?: boolean; final?: string };

// Live transcription has no server VAD. Close the audio turn after a gap
// in transcript deltas. Committing audio never submits the chat draft.
export class LiveDraft {
  private timer?: ReturnType<typeof setTimeout>;
  private phrases = new Map<string, Phrase>();
  private finished = new Set<string>();
  private lastSound = 0;

  constructor(
    private readonly composer: PluginComposerCapability,
    private readonly signal: AbortSignal,
    private readonly send: (event: object) => void,
    private readonly fail: (message: string) => void,
  ) {
    signal.addEventListener("abort", () => clearTimeout(this.timer), { once: true });
  }

  // Deltas may pause in the middle of a sentence. Let microphone activity
  // delay the commit, with the transcript timer as a fallback on older hosts.
  monitor(stream: MediaStream) {
    if (typeof AudioContext === "undefined") return;
    let context: AudioContext | undefined;
    try {
      context = new AudioContext();
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const timer = setInterval(() => {
        if (!this.phrases.size || context?.state !== "running") return;
        analyser.getFloatTimeDomainData(samples);
        const power = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length;
        if (power > 0.0001) this.lastSound = Date.now();
      }, 80);
      this.signal.addEventListener("abort", () => {
        clearInterval(timer);
        void context?.close();
      }, { once: true });
    } catch {
      void context?.close();
    }
  }

  private scheduleCommit(phrase: Phrase) {
    clearTimeout(this.timer);
    const started = Date.now();
    const commit = () => {
      if (this.signal.aborted) return;
      if (Date.now() - this.lastSound < 650 && Date.now() - started < 4000) {
        this.timer = setTimeout(commit, 150);
        return;
      }
      phrase.committed = true;
      try {
        this.send({ type: "input_audio_buffer.commit" });
      } catch {
        this.fail(t("liveDraftFailed"));
      }
    };
    this.timer = setTimeout(commit, 1000);
  }

  discardSpeechInput() {
    clearTimeout(this.timer);
    for (const id of this.phrases.keys()) this.finished.add(id);
    this.phrases.clear();
    this.send({ type: "input_audio_buffer.clear" });
  }

  receive(event: { type?: unknown; item_id?: unknown; delta?: unknown; transcript?: unknown }) {
    if (this.signal.aborted) return;
    if (event.type === "error" || event.type === transcriptEvent + "failed") {
      this.fail(t("liveDraftFailed"));
      return;
    }
    const id = event.item_id;
    if (typeof id !== "string" || !id || this.finished.has(id)) return;
    if (event.type === transcriptEvent + "delta" && typeof event.delta === "string") {
      const phrase: Phrase = this.phrases.get(id) ?? { text: "", inserted: "" };
      phrase.text += event.delta;
      this.phrases.set(id, phrase);
      if (!phrase.committed) this.scheduleCommit(phrase);
    } else if (event.type === transcriptEvent + "completed" && typeof event.transcript === "string") {
      const phrase = this.phrases.get(id);
      if (!phrase?.committed) return;
      phrase.final = event.transcript;
    } else return;
    this.flush();
  }

  private flush() {
    // Completions can arrive out of order. Never let a command overtake text.
    for (const [id, phrase] of this.phrases) {
      const final = phrase.final !== undefined;
      const text = (phrase.final ?? phrase.text).trimStart();
      if (!final && !phrase.inserted) {
        const prefix = normalizeCommand(text).replaceAll(" ", "");
        if (commands.some(command => command.replaceAll(" ", "").startsWith(prefix))) return;
      }
      if (final && !phrase.inserted && isSendCommand(text) && isSendCommand(phrase.text)) {
        this.finished.add(id);
        this.phrases.delete(id);
        void this.composer.submit().then(result => {
          if (!this.signal.aborted && result.status !== "submitted") this.fail(t("draftBlocked"));
        }).catch(() => this.fail(t("draftBlocked")));
        continue;
      }
      // The composer inserts at the caret and supplies word spacing. Retain
      // the unfinished word across deltas and never overwrite manual edits.
      const stable = final ? text : text.replace(/\S+$/, "");
      if (final && !stable.startsWith(phrase.inserted)) {
        // A revised prefix cannot be replaced safely after a manual edit.
        // Leave the draft intact and allow subsequent phrases to proceed.
        this.finished.add(id);
        this.phrases.delete(id);
        continue;
      }
      const next = stable.slice(phrase.inserted.length).trim();
      if (next && this.composer.insertText(next).status !== "inserted") {
        this.fail(t("errComposerGone"));
        return;
      }
      phrase.inserted = stable;
      if (!final) return;
      this.finished.add(id);
      this.phrases.delete(id);
    }
  }
}
