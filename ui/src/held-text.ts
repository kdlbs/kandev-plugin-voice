import type { PluginComposerCapability } from "./host";

type Scope = { taskId?: string | null; sessionId?: string | null };
type Entry = { composer: PluginComposerCapability };

/**
 * Words that arrive after their composer has gone, because the user moved on
 * to another task. They wait here and appear when that composer is back.
 */
const held = new Map<string, string[]>();
const composers = new Map<string, Entry>();

const name = ({ taskId, sessionId }: Scope) => `${taskId ?? ""}:${sessionId ?? ""}`;

function flush(scope: string) {
  const composer = composers.get(scope)?.composer;
  const texts = held.get(scope);
  if (!composer || !texts) return true;
  while (texts.length) {
    if (composer.insertText(texts[0]!).status === "unavailable") return false;
    texts.shift();
  }
  held.delete(scope);
  return true;
}

export function deliverLate(scope: Scope, text: string) {
  const id = name(scope);
  held.set(id, [...(held.get(id) ?? []), text]);
  flush(id);
}

export function registerComposer(scope: Scope, composer: PluginComposerCapability) {
  const id = name(scope);
  const entry = { composer };
  composers.set(id, entry);
  // The composer first restores its own saved draft.
  let attempts = 0;
  let timer = setTimeout(function retry() {
    if (!flush(id) && ++attempts < 20) timer = setTimeout(retry, 250);
  }, 300);
  return () => {
    clearTimeout(timer);
    if (composers.get(id) === entry) composers.delete(id);
  };
}

export function resetHeldText() {
  held.clear();
  composers.clear();
}
