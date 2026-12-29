import { t } from "./strings";
import { host } from "./host";
import { DRAFT_MODEL, getSettings, isLoaded } from "./settings";

type Scope = { taskId?: string; sessionId?: string };
type Tokens = { audio_tokens?: number; text_tokens?: number; image_tokens?: number };
type Usage = {
  input_token_details?: Tokens & { cached_tokens?: number; cached_tokens_details?: Tokens };
  output_token_details?: Tokens;
};
export type UsageEvent = {
  type?: string;
  session?: { model?: string };
  response?: { id?: string; usage?: Usage; model?: string };
};

// USD per million tokens, in audio/text/image order for input and cached input, then audio/text for output. Store the
// computed amount at capture time so future prices don't rewrite history.
const rates = {
  "gpt-realtime-2.1-mini": [10, 0.6, 0.8, 0.3, 0.06, 0.08, 20, 2.4],
  "gpt-realtime-2.1": [32, 4, 5, 0.4, 0.4, 0.5, 64, 24],
} as const;

export function realtimeAudioRates(model: keyof typeof rates): { input: number; output: number } {
  const [input, , , , , , output] = rates[model];
  return { input, output };
}

export function realtimeNano(model: string, usage?: Usage) {
  const base = model.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  const match = Object.keys(rates).find((key) => base === key);
  const input = usage?.input_token_details;
  const output = usage?.output_token_details;
  if (!match || !input || !output) return null;
  if (input.audio_tokens === undefined && input.text_tokens === undefined && input.image_tokens === undefined)
    return null;
  if (output.audio_tokens === undefined && output.text_tokens === undefined) return null;
  const cached = input.cached_tokens_details;
  const cachedCount = (cached?.audio_tokens ?? 0) + (cached?.text_tokens ?? 0) + (cached?.image_tokens ?? 0);
  if ((input.cached_tokens ?? cachedCount) !== cachedCount) return null;
  const counts = [
    (input.audio_tokens ?? 0) - (cached?.audio_tokens ?? 0),
    (input.text_tokens ?? 0) - (cached?.text_tokens ?? 0),
    (input.image_tokens ?? 0) - (cached?.image_tokens ?? 0),
    cached?.audio_tokens ?? 0,
    cached?.text_tokens ?? 0,
    cached?.image_tokens ?? 0,
    output.audio_tokens ?? 0,
    output.text_tokens ?? 0,
  ];
  if (!counts.every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  const prices = rates[match as keyof typeof rates];
  return Math.round(counts.reduce((sum, n, index) => sum + n * prices[index]!, 0) * 1000);
}

export function clipNano(model: string, ms: number) {
  if (model === "browser" || model === "local-whisper") return 0;
  const minutes: Record<string, number> = { [DRAFT_MODEL]: 17_000_000, "gpt-transcribe": 4_500_000, "whisper-1": 6_000_000 };
  const minute = minutes[model] ?? null;
  return minute === null ? null : Math.round((ms * minute) / 60000);
}

// Tracking is on by default, so wait for the saved choice before recording.
function tracking() {
  return isLoaded() && getSettings().trackCosts && !!host().api.supportsCostEstimates;
}

let warned = false;
async function save(input: object) {
  try {
    const response = await host().api.fetch("cost-estimates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      keepalive: true,
    });
    if (!response.ok) throw new Error();
    window.dispatchEvent(new Event("kandev:cost-estimates"));
    return true;
  } catch {
    if (!warned) {
      warned = true;
      host().toast.warning(t("usageWarning"));
    }
    return false;
  }
}

// A recorder belongs to a single composer lifetime. A create dialog may
// close before its final estimate finishes saving.
export class VoiceCosts {
  private pending: Promise<string | undefined>[] = [];
  private started?: number;
  private interval?: ReturnType<typeof setInterval>;
  private seen = new Set<string>();

  constructor(
    private scope: Scope,
    private creating = false,
    private model = "default",
  ) {}

  private record(model: string, durationMs: number, nanoUsd: number | null, eventId?: string) {
    if (!tracking()) return;
    const id = eventId ?? crypto.randomUUID();
    const saved = save({ ...this.scope, id, model, durationMs, nanoUsd });
    if (this.creating) this.pending.push(saved.then((ok) => (ok ? id : undefined)));
  }

  /** Continues on another task. What was used so far stays where it was. */
  forScope(scope: Scope) {
    return new VoiceCosts(scope, false, this.model);
  }

  created(taskId: string) {
    this.creating = false;
    this.scope = { taskId };
    for (const result of this.pending.splice(0)) {
      void result.then((id) => {
        if (id) void save({ attach: true, id, taskId });
      });
    }
  }

  clip(model: string, durationMs: number) {
    this.record(model, durationMs, clipNano(model, durationMs));
  }

  receive(event: UsageEvent) {
    if (event.type === "session.created" && typeof event.session?.model === "string")
      this.model = event.session.model;
    const r = event.response;
    if (event.type !== "response.done" || !r?.id || this.seen.has(r.id)) return;
    this.seen.add(r.id);
    const model = typeof r.model === "string" ? r.model : this.model;
    this.record(model, 0, realtimeNano(model, r.usage), r.id);
  }

  streaming(enabled: boolean) {
    if (enabled && !tracking()) return;
    if (enabled === (this.started !== undefined)) return;
    if (enabled) {
      this.started = performance.now();
      this.interval = setInterval(() => this.flush(), 30000);
    } else {
      clearInterval(this.interval);
      this.flush();
      this.started = undefined;
    }
  }

  private flush() {
    if (this.started === undefined) return;
    const now = performance.now();
    const ms = Math.round(now - this.started);
    this.started = now;
    if (ms > 0) this.clip(DRAFT_MODEL, ms);
  }
}
