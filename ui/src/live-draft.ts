import { host, type PluginComposerCapability } from "./host";
import { editDraft, forgetEdits, insertSpoken } from "./draft-editor";
import { mayBecomeCommand, parseCommand } from "./commands";
import { t } from "./strings";

const transcriptEvent = "conversation.item.input_audio_transcription.";
const FINISH_TIMEOUT_MS = 3000;

type Phrase = { text: string; inserted: string; committed?: boolean; final?: string };

// Live transcription has no server VAD. Close the audio turn after a gap
// in transcript deltas. Committing audio never submits the chat draft.
export class LiveDraft {
  private timer?: ReturnType<typeof setTimeout>;
  private phrases = new Map<string, Phrase>();
  private finished = new Set<string>();
  private lastSound = 0;
  /** Commits the provider has neither confirmed nor refused yet. */
  private commits = 0;
  private awaited = new Set<string>();
  private finishing?: () => void;
  private left?: (text: string) => void;
  /** Whether this run left anything in the draft that is not sent yet. */
  hasUnsentText = false;

  constructor(
    private readonly composer: PluginComposerCapability,
    private readonly signal: AbortSignal,
    private readonly send: (event: object) => void,
    private readonly fail: (message: string) => void,
    private readonly stopListening: () => void = () => {},
  ) {
    signal.addEventListener("abort", () => clearTimeout(this.timer), { once: true });
  }

  /** The user moved to another task. Words that no longer fit go to `late`. */
  leave(late: (text: string) => void) {
    this.left = late;
  }

  owns(id: unknown) {
    return typeof id === "string" && (this.phrases.has(id) || this.awaited.has(id) || this.finished.has(id));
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
        if (Math.sqrt(power) > 0.008) this.lastSound = Date.now();
      }, 100);
      this.signal.addEventListener("abort", () => {
        clearInterval(timer);
        void context?.close();
      }, { once: true });
    } catch {
      void context?.close();
    }
  }

  private commit() {
    this.send({ type: "input_audio_buffer.commit" });
    this.commits++;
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
        this.commit();
      } catch {
        this.fail(t("liveDraftFailed"));
      }
    };
    this.timer = setTimeout(commit, 1000);
  }

  /**
   * Transcribes the audio sent so far and inserts all of it, including the
   * last word, which streaming holds back until it is certain.
   */
  async finish(): Promise<void> {
    if (this.signal.aborted) return;
    clearTimeout(this.timer);
    for (const phrase of this.phrases.values()) phrase.committed = true;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, FINISH_TIMEOUT_MS);
      this.finishing = () => {
        clearTimeout(timer);
        resolve();
      };
      this.signal.addEventListener("abort", this.finishing, { once: true });
      try {
        this.commit();
      } catch {
        this.finishing();
      }
    });
    if (!this.finishing) return;
    this.finishing = undefined;
    if (this.signal.aborted) return;
    // The provider never confirmed these. Their streamed text is the best copy.
    for (const [id, phrase] of this.phrases) this.salvage(id, phrase);
  }

  /** Nothing more will arrive. Keep every word streamed so far. */
  salvageAll() {
    clearTimeout(this.timer);
    for (const [id, phrase] of this.phrases) this.salvage(id, phrase);
    this.finishing?.();
  }

  /** The user started talking again before finish() was done. */
  resume() {
    const resolve = this.finishing;
    this.finishing = undefined;
    resolve?.();
  }

  private salvage(id: string, phrase: Phrase) {
    this.finished.add(id);
    this.phrases.delete(id);
    const text = phrase.text.trimStart();
    if (parseCommand(text, this.composer)) return;
    this.insert(text.slice(phrase.inserted.length).trim(), !!phrase.inserted);
  }

  private checkFinished() {
    if (this.finishing && this.commits <= 0 && !this.awaited.size && !this.phrases.size) this.finishing();
  }

  discardSpeechInput() {
    clearTimeout(this.timer);
    for (const id of this.phrases.keys()) this.finished.add(id);
    this.phrases.clear();
    this.awaited.clear();
    this.hasUnsentText = false;
    this.send({ type: "input_audio_buffer.clear" });
  }

  receive(event: { type?: unknown; item_id?: unknown; delta?: unknown; transcript?: unknown }) {
    if (this.signal.aborted) return;
    const id = event.item_id;
    if (event.type === "error" || event.type === transcriptEvent + "failed") {
      // The last commit is refused when no audio arrived after the one before.
      if (!this.finishing) return this.fail(t("liveDraftFailed"));
      if (typeof id === "string") {
        this.awaited.delete(id);
        const phrase = this.phrases.get(id);
        if (phrase) this.salvage(id, phrase);
      } else this.commits = 0;
      return this.checkFinished();
    }
    if (typeof id !== "string" || !id) return;
    if (event.type === "input_audio_buffer.committed") {
      this.commits--;
      if (!this.finished.has(id)) this.awaited.add(id);
      return this.checkFinished();
    }
    if (this.finished.has(id)) return;
    if (event.type === transcriptEvent + "delta" && typeof event.delta === "string") {
      const phrase: Phrase = this.phrases.get(id) ?? { text: "", inserted: "", committed: !!this.finishing };
      phrase.text += event.delta;
      this.phrases.set(id, phrase);
      if (!phrase.committed) this.scheduleCommit(phrase);
    } else if (event.type === transcriptEvent + "completed" && typeof event.transcript === "string") {
      let phrase = this.phrases.get(id);
      if (!phrase && this.awaited.has(id)) {
        // A short phrase can complete without streaming a single word.
        phrase = { text: event.transcript, inserted: "", committed: true };
        this.phrases.set(id, phrase);
      }
      if (!phrase?.committed) return;
      this.awaited.delete(id);
      phrase.final = event.transcript;
    } else return;
    this.flush();
    this.checkFinished();
  }

  private insert(text: string, samePhrase = false): boolean {
    if (!text) return true;
    if (insertSpoken(this.composer, text, samePhrase).status !== "inserted") {
      if (this.left) {
        this.left(text);
        return true;
      }
      this.fail(t("errComposerGone"));
      return false;
    }
    this.hasUnsentText = true;
    return true;
  }

  private flush() {
    // Completions can arrive out of order. Never let a command overtake text.
    for (const [id, phrase] of this.phrases) {
      const final = phrase.final !== undefined;
      const text = (phrase.final ?? phrase.text).trimStart();
      if (!final && !phrase.inserted && mayBecomeCommand(text, this.composer)) return;
      const command = final && !phrase.inserted ? parseCommand(text, this.composer) : undefined;
      if (command && command === parseCommand(phrase.text, this.composer)) {
        this.finished.add(id);
        this.phrases.delete(id);
        if (command === "stop") {
          if (!this.left) this.stopListening();
          continue;
        }
        if (command !== "send") {
          if (!editDraft(this.composer, command) && !this.left) return this.fail(t("errComposerGone"));
          if (command === "clear") this.hasUnsentText = false;
          continue;
        }
        forgetEdits(this.composer);
        this.hasUnsentText = false;
        void this.composer.submit().then(result => {
          if (result.status === "submitted") return;
          if (this.left) host().toast.error(t("draftBlocked"));
          else if (!this.signal.aborted) this.fail(t("draftBlocked"));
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
      if (!this.insert(stable.slice(phrase.inserted.length).trim(), !!phrase.inserted)) return;
      phrase.inserted = stable;
      if (!final) return;
      this.finished.add(id);
      this.phrases.delete(id);
    }
  }
}
