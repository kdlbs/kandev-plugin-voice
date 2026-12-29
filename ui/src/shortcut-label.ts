import { useSyncExternalStore } from "react";
import { host, PLUGIN_ID } from "./host";
import type { VoiceMode } from "./settings";
import { SHORTCUTS } from "./shortcuts";
import { t } from "./strings";

type Combo = {
  key?: string;
  modifiers?: { ctrlOrCmd?: boolean; ctrl?: boolean; cmd?: boolean; alt?: boolean; shift?: boolean };
};

function saved(mode: VoiceMode): Combo | undefined {
  const state = host().store.getState() as
    | { userSettings?: { keyboardShortcuts?: Record<string, Combo | undefined> } }
    | undefined;
  return state?.userSettings?.keyboardShortcuts?.[`plugin:${PLUGIN_ID}:${SHORTCUTS[mode].id}`];
}

export function shortcutLabel(mode: VoiceMode, mac = /mac/i.test(navigator.platform ?? "")): string {
  const combo = saved(mode) ?? { key: SHORTCUTS[mode].key, modifiers: { ctrlOrCmd: true, shift: true } };
  if (!combo.key) return t("settingsShortcutNone");
  const { ctrlOrCmd, ctrl, cmd, alt, shift } = combo.modifiers ?? {};
  const key = combo.key === " " ? "Space" : combo.key.length === 1 ? combo.key.toUpperCase() : combo.key;
  const parts = mac
    ? [ctrl && "⌃", alt && "⌥", shift && "⇧", (ctrlOrCmd || cmd) && "⌘", key]
    : [(ctrlOrCmd || ctrl) && "Ctrl", cmd && "Meta", alt && "Alt", shift && "Shift", key];
  return parts.filter(Boolean).join(mac ? "" : "+");
}

export function useShortcutLabel(mode: VoiceMode): string {
  const read = () => shortcutLabel(mode);
  return useSyncExternalStore((listener) => host().store.subscribe(listener), read, read) as string;
}
