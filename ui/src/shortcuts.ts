import { releaseHandoff } from "./live-task";
import { runningAction, selectTargetAction, type RegisteredAction } from "./active-action";
import { getSettings, type VoiceMode } from "./settings";

/** Must match `ui.keybindings[]` in manifest.yaml. */
export const SHORTCUTS: Record<VoiceMode, { id: string; key: string }> = {
  // Kept from the time there was one shortcut, so saved overrides still apply.
  device: { id: "toggle-dictation", key: "m" },
  cloud: { id: "cloud-dictation", key: "d" },
  agent: { id: "talk-to-agent", key: "l" },
};

const ACCIDENTAL_TAP_MS = 250;
const MODIFIERS = ["metaKey", "ctrlKey", "altKey", "shiftKey"] as const;

let release: ((cancel?: boolean) => void) | undefined;

export function resetShortcuts() {
  release?.(true);
}

function hold(action: RegisteredAction, event: KeyboardEvent) {
  // The key can go down inside another document, which then also gets the keyup.
  const view: Window = event.view ?? window;
  const modifiers = MODIFIERS.filter((name) => event[name]);
  const started = performance.now();
  const finish = (cancel = false) => {
    release = undefined;
    view.removeEventListener("keyup", keyUp, true);
    view.removeEventListener("blur", blur);
    const tap = cancel || performance.now() - started < ACCIDENTAL_TAP_MS;
    // The run may have followed the user to another task in the meantime.
    const current = action.running?.() === false ? runningAction(action.mode) : action;
    if (current) current.release?.(tap);
    else if (action.mode !== "device") releaseHandoff(action.mode);
  };
  // macOS sends no keyup for a letter while Cmd is down, so letting go of any
  // part of the shortcut has to end it.
  const keyUp = (up: KeyboardEvent) => {
    if (up.code === event.code || modifiers.some((name) => !up[name])) finish();
  };
  const blur = () => finish();
  release = finish;
  view.addEventListener("keyup", keyUp, true);
  view.addEventListener("blur", blur);
  action.press?.();
}

/** Returns whether the plugin used the key press. */
export function pressShortcut(mode: VoiceMode, event: KeyboardEvent): boolean {
  // The host forwards key repeat. A held key must not toggle over and over.
  if (event.repeat || release) return true;
  // People who only record through the server used the original shortcut too.
  const target = selectTargetAction(
    document.activeElement,
    mode === "device" && !getSettings().deviceEnabled ? "cloud" : mode,
  );
  if (!target) return false;
  if (target.press && target.holdToTalk?.()) hold(target, event);
  else target.toggle();
  return true;
}
