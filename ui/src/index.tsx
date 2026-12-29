/**
 * kandev Voice Mode — plugin entry point.
 *
 * Registers dictation in native composers, voice conversations in chat,
 * and the settings and shortcut for Voice Mode.
 */
import { PLUGIN_ID, setHost, clearHost, type PluginHostApi, type PluginRegistry } from "./host";
import { VoiceComposerAction } from "./composer-action";
import { VoiceSettingsPage } from "./settings-page";
import { resetActions } from "./active-action";
import { pressShortcut, resetShortcuts, SHORTCUTS } from "./shortcuts";
import { resetSounds } from "./sounds";
import { loadSettings, resetSettingsStore, startSettingsSync, type VoiceMode } from "./settings";
import { resetRelayProbe } from "./use-dictation";
import { resetHeldText } from "./held-text";
import { closeWarmLink } from "./warm-link";
import { resetProvider } from "./provider";
import { cancelHandoff } from "./live-task";
import { stopActiveVoiceSession } from "./voice-session";

/**
 * The composer slots kandev renders. `chat-input-actions` covers task chat and
 * Quick Chat; the creation forms have their own slots because their
 * identifiers and submit lifecycles differ.
 */
const COMPOSER_SLOTS = [
  "chat-input-actions",
  "task-create-input-actions",
  "new-session-input-actions",
] as const;

export const plugin = {
  initialize(registry: PluginRegistry, host: PluginHostApi): void {
    setHost(host);

    for (const slot of COMPOSER_SLOTS) {
      registry.registerComponent(slot, VoiceComposerAction);
    }
    // Current hosts expose the personal settings composition: rows and groups
    // are host-styled, so the page keeps its structure when plugin CSS fails.
    // Earlier supported hosts keep the legacy administrator-only slot and the
    // same semantic controls.
    const hostUsesPersonalSettings =
      typeof (host.ui as Record<string, unknown>).SettingsRow === "function";
    registry.registerComponent(
      hostUsesPersonalSettings ? "plugin-personal-settings" : "plugin-settings",
      VoiceSettingsPage,
    );
    for (const mode of Object.keys(SHORTCUTS) as VoiceMode[]) {
      registry.registerKeybinding(SHORTCUTS[mode].id, (event) => {
        // Only claim the keypress when a composer actually took it. Returning
        // without acting lets whatever else is bound to the combo run.
        if (pressShortcut(mode, event)) event.preventDefault();
      });
    }

    // Warm the cache and follow other tabs. Both are best-effort: a failure
    // leaves the defaults in place rather than hiding the button.
    void loadSettings();
    startSettingsSync();
  },

  destroy(): void {
    // kandev revokes the registrations itself; this clears the module state
    // those registrations closed over, so a disable/enable cycle in the same
    // tab starts clean rather than replaying a stale host or settings cache.
    resetShortcuts();
    resetActions();
    cancelHandoff();
    stopActiveVoiceSession();
    closeWarmLink();
    resetHeldText();
    resetProvider();
    resetSounds();
    resetSettingsStore();
    resetRelayProbe();
    clearHost();
  },
};

declare global {
  interface Window {
    registerKandevPlugin?: (id: string, plugin: unknown) => void;
  }
}

window.registerKandevPlugin?.(PLUGIN_ID, plugin);

export default plugin;
