import type { VoiceCommand } from "./commands";
import type { PluginComposerCapability } from "./host";

type EditCommand = Extract<VoiceCommand, "newline" | "undo" | "clear">;

/**
 * How many composer edits each spoken phrase took. Streaming inserts a phrase
 * in pieces, while "undo" should take back the whole phrase.
 */
const edits = new WeakMap<PluginComposerCapability, number[]>();

function add(composer: PluginComposerCapability, samePhrase = false) {
  const history = edits.get(composer) ?? [];
  if (samePhrase && history.length) history[history.length - 1]! += 1;
  else history.push(1);
  edits.set(composer, history);
}

export function insertSpoken(composer: PluginComposerCapability, text: string, samePhrase = false) {
  const result = composer.insertText(text);
  if (result.status === "inserted") add(composer, samePhrase);
  return result;
}

export function forgetEdits(composer: PluginComposerCapability) {
  edits.delete(composer);
}

/** False when the composer is gone. Nothing to undo or clear is not a failure. */
export function editDraft(composer: PluginComposerCapability, command: EditCommand): boolean {
  if (command === "undo") {
    for (let left = edits.get(composer)?.pop() ?? 1; left > 0; left--) {
      const status = composer.undo?.().status;
      if (status === "undone") continue;
      // The user typed in between. Older edits are no longer safe to undo.
      forgetEdits(composer);
      return status === "nothing";
    }
    return true;
  }
  const status = (command === "newline" ? composer.insertLineBreak?.() : composer.clear?.())?.status;
  if (status === "inserted" || status === "cleared") add(composer);
  return status !== undefined && status !== "unavailable";
}
