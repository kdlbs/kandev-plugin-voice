import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { resetActions } from "./active-action";
import { pressShortcut, resetShortcuts } from "./shortcuts";
import { installFakeHost } from "./test-host";
import { CoordinatorVoiceAction } from "./coordinator-action";
import type { PluginConversationVoiceActivity } from "./host";

type ConnectionCallbacks = {
  onState(state: string): void;
  onCaption(caption: string): void;
  onError(error: string): void;
  getActivity?(signal: AbortSignal): unknown;
  interrupt?(signal: AbortSignal): Promise<unknown>;
  onFinished?(result: { unsent: boolean; byCommand: boolean }): void;
};

const { move, start, setMuted, enableMicrophone, finish, setPaused, resume } = vi.hoisted(() => ({
  move: { allowed: false, attach: vi.fn<(callbacks: ConnectionCallbacks) => void>() },
  start: vi.fn<(callbacks: ConnectionCallbacks) => string | undefined>(),
  setMuted: vi.fn<(muted: boolean) => void>(),
  enableMicrophone: vi.fn(),
  finish: vi.fn<(callbacks: ConnectionCallbacks) => boolean | void>(),
  setPaused: vi.fn<(paused: boolean) => void>(),
  resume: vi.fn(),
}));

vi.mock("./coordinator-connection", () => ({
  CoordinatorVoiceConnection: class {
    constructor(_audio: unknown, public callbacks: ConnectionCallbacks) {}
    start() { this.callbacks.onState(start(this.callbacks) ?? "listening"); }
    detach() {
      if (move.allowed) this.callbacks.onState("idle");
      return move.allowed;
    }
    attach(_audio: unknown, callbacks: ConnectionCallbacks) {
      this.callbacks = callbacks;
      move.attach(callbacks);
      callbacks.onState("listening");
    }
    release() { return false; }
    stop() { this.callbacks.onState("idle"); }
    setMuted(muted: boolean) { setMuted(muted); }
    enableMicrophone() { enableMicrophone(); }
    setPaused(paused: boolean) { setPaused(paused); }
    resume() { resume(); }
    // Tests that need the time in between return true and end it themselves.
    finish() { if (!finish(this.callbacks)) this.callbacks.onState("idle"); }
  },
}));

afterEach(() => {
  resetShortcuts();
  resetActions();
});

it("renders a plugin-owned voice panel with captions until the conversation ends", () => {
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  const view = render(createElement(CoordinatorVoiceAction, {
    coordinator: { ask: vi.fn() }, scope: { taskId: "task", sessionId: "session" }, disabled: false, touch: false, voice: "marin",
  }));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Talk to agent" }));
    const panel = screen.getByRole("region", { name: "Voice conversation" });
    expect(within(panel).getByRole("status").textContent).toBe("Listening");
    fireEvent.pointerDown(document.body);
    const callbacks = start.mock.lastCall?.[0];
    act(() => {
      callbacks?.onState("speaking");
      callbacks?.onCaption("The release is ready.");
    });
    expect(within(panel).getByText("The release is ready.")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "End voice conversation" }));
    expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("keeps the caption footprint and only animates newly appended caption text after connection", () => {
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  const view = render(createElement(CoordinatorVoiceAction, {
    coordinator: { ask: vi.fn() }, scope: { taskId: "task", sessionId: "session" }, disabled: false, touch: false, voice: "marin",
  }));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Talk to agent" }));
    const callbacks = start.mock.lastCall?.[0];
    act(() => callbacks?.onState("signaling"));
    expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
    act(() => callbacks?.onState("speaking"));
    const panel = screen.getByRole("region", { name: "Voice conversation" });
    expect(panel.getAttribute("data-established")).toBe("true");
    const captionSlot = panel.querySelector(".kv-voice-caption-slot");
    expect(captionSlot).toBeTruthy();
    act(() => callbacks?.onCaption("The release"));
    expect(captionSlot?.querySelector(".kv-voice-caption-new")?.textContent).toBe("The release");
    act(() => callbacks?.onCaption("The release is ready."));
    expect(captionSlot?.querySelector(".kv-voice-caption-new")?.textContent).toBe(" is ready.");
    act(() => callbacks?.onCaption("Release ready."));
    expect(captionSlot?.querySelector(".kv-voice-caption-new")).toBeNull();
    act(() => callbacks?.onState("listening"));
    expect(panel.querySelector(".kv-voice-caption-slot")).toBe(captionSlot);
    expect(captionSlot?.textContent).toBe("");
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("offers a microphone gesture and retains the retryable error after capture fails", () => {
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  const view = render(createElement(CoordinatorVoiceAction, {
    coordinator: { ask: vi.fn() }, scope: { taskId: "task", sessionId: "session" }, disabled: false, touch: false, voice: "marin",
  }));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Talk to agent" }));
    const callbacks = start.mock.lastCall?.[0];
    act(() => callbacks?.onState("awaiting-microphone"));
    fireEvent.click(screen.getByRole("button", { name: "Enable microphone" }));
    expect(enableMicrophone).toHaveBeenCalledOnce();
    act(() => {
      callbacks?.onState("idle");
      callbacks?.onError("Check your browser’s microphone settings.");
    });
    expect(screen.getByRole("alert").textContent).toMatch(/microphone settings/);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Listening");
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("forwards native actions without interrupting the agent when voice stops", async () => {
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  const activity: PluginConversationVoiceActivity = {
    state: "working", tools: [{ label: "Read files", status: "running" }],
  };
  const conversation = {
    ask: vi.fn(),
    getActivity: vi.fn(() => activity),
    interrupt: vi.fn(async () => ({ status: "cancelled" as const })),
  };
  const props = { coordinator: conversation, scope: { taskId: "task", sessionId: "session" }, disabled: false, touch: false, voice: "marin" } as const;
  const view = render(createElement(CoordinatorVoiceAction, props));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Talk to agent" }));
    const callbacks = start.mock.lastCall?.[0];
    expect(callbacks?.getActivity?.(new AbortController().signal)).toBe(activity);
    expect(conversation.interrupt).not.toHaveBeenCalled();
    await expect(callbacks?.interrupt?.(new AbortController().signal)).resolves.toEqual({ status: "cancelled" });
    expect(conversation.interrupt).toHaveBeenCalledOnce();
    view.rerender(createElement(CoordinatorVoiceAction, { ...props, disabled: true }));
    fireEvent.click(within(screen.getByRole("region", { name: "Voice conversation" })).getByRole("button", { name: "End voice conversation" }));
    expect(conversation.interrupt).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Talk to agent" }).hasAttribute("disabled")).toBe(true);
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("controls microphone mute in the plugin panel and resets it between conversations", () => {
  setMuted.mockClear();
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  const view = render(createElement(CoordinatorVoiceAction, {
    coordinator: { ask: vi.fn() }, scope: { taskId: "task", sessionId: "session" }, disabled: false, touch: false, voice: "marin",
  }));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Talk to agent" }));
    const panel = screen.getByRole("region", { name: "Voice conversation" });
    const mute = within(panel).getByRole("button", { name: "Mute microphone" });
    fireEvent.click(mute);
    expect(setMuted).toHaveBeenLastCalledWith(true);
    expect(mute.getAttribute("aria-pressed")).toBe("true");
    expect(within(panel).getByRole("status").textContent).toBe("Microphone muted");
    act(() => start.mock.lastCall?.[0]?.onState("speaking"));
    expect(within(panel).getByRole("status").textContent).toBe("Playing the reply");
    fireEvent.click(within(panel).getByRole("button", { name: "End voice conversation" }));
    fireEvent.click(screen.getByRole("button", { name: "Talk to agent" }));
    expect(within(screen.getByRole("region")).getByRole("button", {
      name: "Mute microphone",
    }).getAttribute("aria-pressed")).toBe("false");
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("prevents a second control from opening a concurrent connection", () => {
  start.mockClear();
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  const coordinator = { coordinatorId: "test", workspaceId: "test", ask: vi.fn() };
  const props = { coordinator, scope: { taskId: "task", sessionId: "session" }, disabled: false, touch: false, voice: "marin" as const };
  const first = render(createElement(CoordinatorVoiceAction, props));
  const second = render(createElement(CoordinatorVoiceAction, props));
  try {
    const [firstControl, secondControl] = screen.getAllByRole("button", { name: "Talk to agent" });
    if (!firstControl || !secondControl) throw new Error("Expected both voice controls");
    fireEvent.click(firstControl);
    fireEvent.click(secondControl);
    expect(start).toHaveBeenCalledTimes(1);
    expect(secondControl.hasAttribute("disabled")).toBe(true);
    first.unmount();
    expect(secondControl.hasAttribute("disabled")).toBe(false);
    fireEvent.click(secondControl);
    expect(start).toHaveBeenCalledTimes(2);
  } finally {
    first.unmount();
    second.unmount();
    vi.unstubAllGlobals();
  }
});

it("reconnects a silent call to the selected task, preserving mic mute and clearing the previous caption", async () => {
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  let tasks = { activeTaskId: "a", activeSessionId: "1" };
  const listeners = new Set<() => void>();
  host.store = {
    getState: () => ({ tasks }),
    subscribe(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
  const launcher = (taskId: string, sessionId: string) => createElement(CoordinatorVoiceAction, {
    key: taskId, scope: { taskId, sessionId }, coordinator: { ask: vi.fn() },
    followTasks: true, spokenReplies: false, disabled: false, touch: false, voice: "marin",
  });
  const view = render(launcher("a", "1"));
  try {
    fireEvent.click(screen.getByTestId("voice-plugin-chat-voice"));
    const first = start.mock.lastCall?.[0];
    act(() => first?.onCaption("A private answer"));
    expect(screen.getByText("A private answer")).toBeTruthy();
    fireEvent.click(screen.getByTestId("voice-plugin-mute"));
    setMuted.mockClear();
    await act(async () => {
      tasks = { activeTaskId: "b", activeSessionId: "2" };
      [...listeners].forEach(cb => cb());
      view.rerender(launcher("b", "2"));
    });
    expect(screen.getByRole("status").textContent).toContain("Spoken replies off");
    expect(start.mock.lastCall?.[0]).not.toBe(first);
    expect(screen.queryByText("A private answer")).toBeNull();
    expect(setMuted).toHaveBeenCalledExactlyOnceWith(true);
    fireEvent.click(screen.getByTestId("voice-plugin-chat-voice"));
    expect(listeners.size).toBe(0);
    await act(async () => view.rerender(launcher("a", "1")));
    expect(screen.queryByTestId("voice-plugin-panel")).toBeNull();
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("ends a voice call when its task is deselected and following is off", () => {
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  let tasks = { activeTaskId: "a", activeSessionId: "1" };
  const listeners = new Set<() => void>();
  host.store = {
    getState: () => ({ tasks }),
    subscribe(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
  const view = render(createElement(CoordinatorVoiceAction, {
    scope: { taskId: "a", sessionId: "1" }, coordinator: { ask: vi.fn() },
    followTasks: false, disabled: false, touch: false, voice: "marin",
  }));
  try {
    fireEvent.click(screen.getByTestId("voice-plugin-chat-voice"));
    expect(screen.getByTestId("voice-plugin-chat-voice").getAttribute("data-state")).toBe("listening");
    act(() => {
      tasks = { activeTaskId: "b", activeSessionId: "2" };
      [...listeners].forEach(cb => cb());
    });
    expect(screen.getByTestId("voice-plugin-chat-voice").getAttribute("data-state")).toBe("idle");
    expect(listeners.size).toBe(0);
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("puts the live draft label inside the one button that stops transcription", () => {
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  const view = render(createElement(CoordinatorVoiceAction, {
    coordinator: { ask: vi.fn() }, scope: { taskId: "task", sessionId: "session" },
    disabled: false, touch: false, voice: "marin", showActiveLabel: true,
    draft: {
      insertText: () => ({ status: "inserted" as const }),
      focus: () => ({ status: "focused" as const }),
      submit: async () => ({ status: "submitted" as const }),
    },
  }));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Cloud dictation" }));
    const stop = screen.getByRole("button", { name: "End voice conversation" });
    expect(within(stop).getByText("Live draft")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(stop).getByText("Live draft"));
    expect(screen.getByRole("button", { name: "Cloud dictation" })).toBeTruthy();
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("keeps live draft handoff in the toolbar and shows prompts that need attention", async () => {
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  let tasks = { activeTaskId: "a", activeSessionId: "1" };
  const listeners = new Set<() => void>();
  host.store = {
    getState: () => ({ tasks }),
    subscribe(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
  const launcher = (taskId: string, sessionId: string) => createElement(CoordinatorVoiceAction, {
    key: taskId, scope: { taskId, sessionId }, coordinator: { ask: vi.fn() }, mode: "cloud",
    followTasks: true, disabled: false, touch: false, voice: "marin", showActiveLabel: true,
    draft: {
      insertText: () => ({ status: "inserted" as const }),
      focus: () => ({ status: "focused" as const }),
      submit: async () => ({ status: "submitted" as const }),
    },
  });
  const switchTask = async (taskId: string, sessionId: string) => {
    await act(async () => {
      tasks = { activeTaskId: taskId, activeSessionId: sessionId };
      [...listeners].forEach(cb => cb());
      view.rerender(launcher(taskId, sessionId));
    });
  };
  const view = render(launcher("a", "1"));
  try {
    fireEvent.click(screen.getByTestId("voice-plugin-cloud-live"));
    const first = start.mock.lastCall?.[0];
    act(() => first?.onState("signaling"));
    expect(screen.queryByTestId("voice-plugin-panel")).toBeNull();
    expect(screen.getByTestId("voice-plugin-cloud-live").textContent).toBe("Starting…");
    act(() => first?.onState("listening"));

    start.mockReturnValueOnce("checking-access");
    await switchTask("b", "2");
    const second = start.mock.lastCall?.[0];
    const control = screen.getByTestId("voice-plugin-cloud-live");
    expect(control.textContent).toBe("Reconnecting…");
    expect(screen.queryByTestId("voice-plugin-panel")).toBeNull();

    act(() => second?.onState("awaiting-microphone"));
    expect(screen.getByRole("button", { name: "Enable microphone" })).toBeTruthy();
    act(() => second?.onState("signaling"));
    expect(screen.queryByTestId("voice-plugin-panel")).toBeNull();
    act(() => second?.onState("listening"));
    expect(control.textContent).toBe("Live draft");
    expect(screen.queryByTestId("voice-plugin-panel")).toBeNull();

    start.mockReturnValueOnce("signaling");
    await switchTask("c", "3");
    const third = start.mock.lastCall?.[0];
    act(() => {
      third?.onState("idle");
      third?.onError("Could not reconnect");
    });
    expect(screen.getByRole("alert").textContent).toBe("Could not reconnect");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

function renderMode(mode: "cloud" | "agent", props: object = {}) {
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => (run(0), 1));
  const submit = vi.fn(async () => ({ status: "submitted" as const }));
  const view = render(createElement(CoordinatorVoiceAction, {
    coordinator: { ask: vi.fn() }, scope: { taskId: "task", sessionId: "session" },
    disabled: false, touch: false, voice: "marin", showActiveLabel: true, mode, holdToTalk: true,
    draft: mode === "cloud" ? {
      insertText: () => ({ status: "inserted" as const }),
      focus: () => ({ status: "focused" as const }),
      submit,
    } : undefined,
    ...props,
  }));
  return { submit, done: () => { view.unmount(); vi.unstubAllGlobals(); } };
}

const shortcut = () => new KeyboardEvent("keydown", { code: "KeyD", key: "d", metaKey: true, shiftKey: true });

it("talks while the shortcut is held and finishes on release", () => {
  finish.mockClear();
  start.mockClear();
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const { submit, done } = renderMode("cloud");
  try {
    act(() => { expect(pressShortcut("cloud", shortcut())).toBe(true); });
    expect(start).toHaveBeenCalledOnce();
    now.mockReturnValue(2000);
    act(() => { window.dispatchEvent(new KeyboardEvent("keyup", { code: "MetaLeft", shiftKey: true })); });
    expect(finish).toHaveBeenCalledOnce();
    act(() => start.mock.lastCall?.[0].onFinished?.({ unsent: true, byCommand: false }));
    expect(submit).not.toHaveBeenCalled();
  } finally {
    done();
    now.mockRestore();
  }
});

it("sends on release only when asked to and only when there is something to send", async () => {
  const { submit, done } = renderMode("cloud", { sendWhenFinished: true });
  try {
    act(() => { pressShortcut("cloud", shortcut()); });
    const callbacks = start.mock.lastCall?.[0];
    await act(async () => callbacks?.onFinished?.({ unsent: false, byCommand: false }));
    await act(async () => callbacks?.onFinished?.({ unsent: true, byCommand: true }));
    expect(submit).not.toHaveBeenCalled();
    await act(async () => callbacks?.onFinished?.({ unsent: true, byCommand: false }));
    expect(submit).toHaveBeenCalledOnce();
  } finally {
    done();
  }
});

it("discards an accidental tap of a hold shortcut", () => {
  finish.mockClear();
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const { done } = renderMode("cloud");
  try {
    act(() => { pressShortcut("cloud", shortcut()); });
    now.mockReturnValue(80);
    act(() => { window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyD", metaKey: true, shiftKey: true })); });
    expect(finish).not.toHaveBeenCalled();
    expect(screen.getByTestId("voice-plugin-cloud-live").getAttribute("data-state")).toBe("idle");
  } finally {
    done();
    now.mockRestore();
  }
});

it("keeps a held conversation connected between presses", () => {
  setPaused.mockClear();
  start.mockClear();
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const { done } = renderMode("agent");
  try {
    act(() => { pressShortcut("agent", shortcut()); });
    now.mockReturnValue(2000);
    act(() => { window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyD" })); });
    expect(setPaused).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("status").textContent).toBe("Hold the shortcut to talk");
    act(() => { pressShortcut("agent", shortcut()); });
    expect(setPaused).toHaveBeenLastCalledWith(false);
    expect(start).toHaveBeenCalledOnce();
  } finally {
    done();
    now.mockRestore();
  }
});

it("shows that it is finishing, and stops at once on a second click", () => {
  finish.mockImplementationOnce((callbacks) => { callbacks.onState("finishing"); return true; });
  const { done } = renderMode("cloud", { holdToTalk: false });
  try {
    const button = screen.getByTestId("voice-plugin-cloud-live");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button.textContent).toBe("Finishing…");
    fireEvent.click(button);
    expect(button.getAttribute("data-state")).toBe("idle");
  } finally {
    done();
  }
});

it("carries a held conversation to the next task and ends the press there", async () => {
  const host = installFakeHost();
  host.ui.Button = "button";
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  let tasks = { activeTaskId: "a", activeSessionId: "1" };
  const listeners = new Set<() => void>();
  host.store = {
    getState: () => ({ tasks }),
    subscribe(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
  const launcher = (taskId: string, sessionId: string) => createElement(CoordinatorVoiceAction, {
    key: taskId, scope: { taskId, sessionId }, coordinator: { ask: vi.fn() }, mode: "agent",
    followTasks: true, holdToTalk: true, disabled: false, touch: false, voice: "marin",
  });
  const view = render(launcher("a", "1"));
  move.allowed = true;
  start.mockClear();
  setPaused.mockClear();
  const now = vi.spyOn(performance, "now").mockReturnValue(1000);
  try {
    act(() => { pressShortcut("agent", new KeyboardEvent("keydown", { code: "KeyL", ctrlKey: true })); });
    await act(async () => {
      tasks = { activeTaskId: "b", activeSessionId: "2" };
      [...listeners].forEach(cb => cb());
      view.rerender(launcher("b", "2"));
    });
    expect(move.attach).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
    expect(screen.getByTestId("voice-plugin-chat-voice").getAttribute("data-state")).toBe("listening");
    now.mockReturnValue(3000);
    act(() => { window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyL", ctrlKey: true })); });
    expect(setPaused).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("status").textContent).toMatch(/hold/i);
  } finally {
    move.allowed = false;
    now.mockRestore();
    view.unmount();
    vi.unstubAllGlobals();
  }
});
