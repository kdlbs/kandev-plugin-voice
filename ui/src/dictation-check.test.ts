import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DictationCheck } from "./dictation-check";
import { DEFAULT_SETTINGS, resetSettingsStore } from "./settings";
import { installFakeHost } from "./test-host";
import { resetRelayProbe } from "./use-dictation";
import type { SpeechRecognitionInstance } from "./engines/web-speech";

let recognition: SpeechRecognitionInstance;
const abort = vi.fn();
const start = vi.fn();

beforeEach(() => {
  installFakeHost();
  vi.stubGlobal(
    "SpeechRecognition",
    class {
      constructor() {
        recognition = this as unknown as SpeechRecognitionInstance;
      }
      start = start;
      abort = abort;
      stop() {
        recognition.onend?.();
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  resetSettingsStore();
  resetRelayProbe();
});

function mount() {
  return render(createElement(DictationCheck, { engine: "webSpeech", settings: DEFAULT_SETTINGS }));
}

it("waits for a user gesture and displays even send commands as plain text", async () => {
  mount();
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Test dictation"));
  expect(start).toHaveBeenCalledOnce();
  recognition.onresult?.({
    resultIndex: 0,
    results: [{ isFinal: true, length: 1, 0: { transcript: "Kandev, send" } }],
  });
  fireEvent.click(screen.getByText("Stop & check"));
  expect(await screen.findByText("Kandev, send")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("Dictation works");
  fireEvent.click(screen.getByText("Test again"));
  expect(screen.queryByText("Kandev, send")).toBeNull();
  fireEvent.click(screen.getByText("Stop & check"));
  expect(screen.getByRole("status").textContent).toContain("No speech");
});

it("limits recording time and cancels on unmount", async () => {
  vi.useFakeTimers();
  try {
    const view = mount();
    fireEvent.click(screen.getByText("Test dictation"));
    await act(async () => vi.advanceTimersByTimeAsync(10000).then(() => {}));
    expect(screen.getByText(/No speech detected/)).toBeTruthy();
    fireEvent.click(screen.getByText("Test again"));
    view.unmount();
    expect(abort).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("reports denied permission and follows browser changes", async () => {
  const status = Object.assign(new EventTarget(), { state: "denied" });
  vi.stubGlobal("navigator", { permissions: { query: async () => status } });
  mount();
  expect(await screen.findByText("Microphone blocked")).toBeTruthy();
  expect(screen.getByText("Test dictation").hasAttribute("disabled")).toBe(true);
  act(() => {
    status.state = "granted";
    status.dispatchEvent(new Event("change"));
  });
  expect(screen.getByText("Microphone allowed")).toBeTruthy();
  expect(screen.getByText("Test dictation").hasAttribute("disabled")).toBe(false);
  expect(start).not.toHaveBeenCalled();
});

it("reports browser service failure without falling back to another engine", async () => {
  const capture = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: capture } });
  vi.stubGlobal("Worker", class {});
  vi.stubGlobal("MediaRecorder", class {});
  mount();
  fireEvent.click(screen.getByText("Test dictation"));
  act(() => recognition.onerror?.({ error: "network" }));
  expect(await screen.findByText(/Browser speech couldn’t connect/)).toBeTruthy();
  expect(capture).not.toHaveBeenCalled();
});
