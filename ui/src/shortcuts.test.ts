import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerAction, resetActions } from "./active-action";
import { resetSettingsStore, updateSettings, type VoiceMode } from "./settings";
import { pressShortcut, resetShortcuts, SHORTCUTS } from "./shortcuts";
import { shortcutLabel } from "./shortcut-label";
import { installFakeHost } from "./test-host";

function mount(mode: VoiceMode, holds = false) {
  const element = document.createElement("div");
  document.body.append(element);
  const action = {
    element, mode, usable: () => true, holdToTalk: () => holds,
    toggle: vi.fn(), press: vi.fn(), release: vi.fn(),
  };
  registerAction(action);
  return action;
}

const down = (init: KeyboardEventInit = {}) =>
  new KeyboardEvent("keydown", { code: "KeyD", ctrlKey: true, shiftKey: true, ...init });

let now: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetSettingsStore();
  installFakeHost();
  now = vi.spyOn(performance, "now").mockReturnValue(0);
});
afterEach(() => {
  resetShortcuts();
  resetActions();
  document.body.innerHTML = "";
  now.mockRestore();
});

it("sends each shortcut to its own mode", () => {
  const cloud = mount("cloud");
  const agent = mount("agent");
  expect(pressShortcut("cloud", down())).toBe(true);
  expect(cloud.toggle).toHaveBeenCalledOnce();
  expect(agent.toggle).not.toHaveBeenCalled();
  expect(pressShortcut("device", down())).toBe(false);
});

it("starts once while the key repeats and ends when any part is released", () => {
  const cloud = mount("cloud", true);
  pressShortcut("cloud", down());
  expect(pressShortcut("cloud", down({ repeat: true }))).toBe(true);
  expect(cloud.press).toHaveBeenCalledOnce();
  now.mockReturnValue(1000);
  window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyX", ctrlKey: true, shiftKey: true }));
  expect(cloud.release).not.toHaveBeenCalled();
  window.dispatchEvent(new KeyboardEvent("keyup", { code: "ShiftLeft", ctrlKey: true }));
  window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyD" }));
  expect(cloud.release).toHaveBeenCalledExactlyOnceWith(false);
});

it("lets go when the window loses focus, because the key release never arrives", () => {
  const cloud = mount("cloud", true);
  pressShortcut("cloud", down());
  now.mockReturnValue(1000);
  window.dispatchEvent(new Event("blur"));
  expect(cloud.release).toHaveBeenCalledExactlyOnceWith(false);
});

it("does not toggle repeatedly while a toggle shortcut is held", () => {
  const cloud = mount("cloud");
  pressShortcut("cloud", down());
  pressShortcut("cloud", down({ repeat: true }));
  expect(cloud.toggle).toHaveBeenCalledOnce();
});

it("keeps the original shortcut working for people who only use the cloud", async () => {
  await updateSettings({ deviceEnabled: false, cloudEnabled: true });
  const cloud = mount("cloud");
  pressShortcut("device", down());
  expect(cloud.toggle).toHaveBeenCalledOnce();
});

it("matches the shortcuts declared in the manifest", () => {
  const manifest = readFileSync(`${process.cwd()}/../manifest.yaml`, "utf8");
  for (const { id, key } of Object.values(SHORTCUTS)) {
    expect(manifest).toMatch(new RegExp(`id: "${id}"\\n(?:.*\\n){0,3}?.*mod\\+shift\\+${key}`));
  }
  expect(shortcutLabel("cloud", true)).toBe("⇧⌘D");
  expect(shortcutLabel("cloud", false)).toBe("Ctrl+Shift+D");
});
