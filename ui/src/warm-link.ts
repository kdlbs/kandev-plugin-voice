import { RealtimeLink, type LinkRequest } from "./realtime-link";
import { DRAFT_MODEL, getSettings, KEEP_READY_MS, LIVE_DELAY, subscribeSettings } from "./settings";

// OpenAI ends a session after 60 minutes. Replace ours before that.
const MAX_AGE_MS = 55 * 60_000;
const OPEN_TIMEOUT_MS = 30_000;
const RETURN_WAIT_MS = 2500;

type Warm = { link: RealtimeLink; key: string; until: number; scope: LinkRequest["scope"]; timer?: ReturnType<typeof setTimeout> };

let warm: Warm | undefined;
let opening: AbortController | undefined;
let returning: Promise<unknown> | undefined;

/** Everything that is fixed once a transcription session exists. */
export function transcriptionHints() {
  const { cloudLanguages, vocabulary, liveSpeed } = getSettings();
  return { languages: cloudLanguages, keywords: vocabulary, delay: LIVE_DELAY[liveSpeed] };
}

function key() {
  return JSON.stringify(transcriptionHints());
}

function drop() {
  clearTimeout(warm?.timer);
  warm?.link.close();
  warm = undefined;
  unsubscribe?.();
  unsubscribe = undefined;
}

export function closeWarmLink() {
  opening?.abort();
  opening = undefined;
  returning = undefined;
  drop();
}

let unsubscribe: (() => void) | undefined;

function watchSettings() {
  unsubscribe?.();
  unsubscribe = subscribeSettings(() => {
    const { enabled, cloudEnabled, cloudEngine, cloudStayConnected } = getSettings();
    if (warm?.key === key() && enabled && cloudEnabled && cloudEngine === "live" && cloudStayConnected) return;
    closeWarmLink();
  });
}

function store(next: Omit<Warm, "timer">) {
  drop();
  const current: Warm = next;
  warm = current;
  watchSettings();
  const refreshAt = next.link.openedAt + MAX_AGE_MS;
  const refresh = () => {
    if (warm !== current) return;
    drop();
    if (Date.now() < current.until) void reopen(current);
  };
  current.link.owner = { onLost: refresh };
  current.timer = setTimeout(refresh, Math.max(0, Math.min(current.until, refreshAt) - Date.now()));
}

/** Replaces a dropped or expiring connection in the background, once. */
async function reopen({ scope, until }: Warm) {
  opening?.abort();
  const controller = new AbortController();
  opening = controller;
  const wantedKey = key();
  const link = new RealtimeLink();
  const timer = setTimeout(() => controller.abort(), OPEN_TIMEOUT_MS);
  const finish = () => {
    clearTimeout(timer);
    if (opening === controller) opening = undefined;
  };
  controller.signal.addEventListener("abort", () => {
    if (!link.ready) link.close();
    finish();
  }, { once: true });
  link.owner = {
    onLost: finish,
    onReady: () => {
      if (controller.signal.aborted) return;
      finish();
      store({ link, key: wantedKey, scope, until });
    },
  };
  // A background attempt that fails is not news. The next press connects.
  await link.negotiate({ scope, model: DRAFT_MODEL, hints: transcriptionHints() }, controller.signal)
    .catch(() => controller.abort());
}

/** A run that is still finishing will hand its connection back. */
export function expectWarmLink(ended: Promise<void>) {
  const pending = ended.finally(() => {
    if (returning === pending) returning = undefined;
  });
  returning = pending;
}

/** Takes over the ready connection, if there is one that fits the settings. */
export async function takeWarmLink(signal: AbortSignal): Promise<RealtimeLink | undefined> {
  // A run that is just ending gives its connection back in a moment.
  const deadline = Date.now() + RETURN_WAIT_MS;
  while (returning && !signal.aborted && Date.now() < deadline) {
    await Promise.race([returning, new Promise((resolve) => setTimeout(resolve, deadline - Date.now()))]);
  }
  opening?.abort();
  if (signal.aborted || !warm) return;
  const { link } = warm;
  clearTimeout(warm.timer);
  if (warm.key !== key() || !link.open || Date.now() - link.openedAt > MAX_AGE_MS) {
    drop();
    return;
  }
  warm = undefined;
  link.owner = {};
  return link;
}

/** Keeps a connection for the next press, without a microphone attached. */
export function keepLinkReady(link: RealtimeLink, usedKey: string, scope: LinkRequest["scope"]) {
  const { cloudStayConnected, cloudKeepReady } = getSettings();
  if (!cloudStayConnected || !link.open || usedKey !== key()) {
    link.close();
    return;
  }
  link.owner = {};
  const work = Promise.all([link.attach(null), link.separate()]).then(([, separated]) => {
    if (returning !== work || !separated || !link.open || usedKey !== key()) return link.close();
    store({ link, key: usedKey, scope, until: Date.now() + KEEP_READY_MS[cloudKeepReady] });
  }, () => link.close()).finally(() => {
    if (returning === work) returning = undefined;
  });
  returning = work;
}
