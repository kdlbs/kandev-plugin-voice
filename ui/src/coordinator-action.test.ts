import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { installFakeHost } from "./test-host";
import { CoordinatorVoiceAction } from "./coordinator-action";
import type { PluginConversationVoiceActivity } from "./host";

type ConnectionCallbacks = {
  onState(state: string): void;
  onCaption(caption: string): void;
  onError(error: string): void;
  getActivity?(signal: AbortSignal): unknown;
  interrupt?(signal: AbortSignal): Promise<unknown>;
};

const { start, setMuted, enableMicrophone } = vi.hoisted(() => ({
  start: vi.fn<(callbacks: ConnectionCallbacks) => string | undefined>(),
  setMuted: vi.fn<(muted: boolean) => void>(),
  enableMicrophone: vi.fn(),
}));

vi.mock("./coordinator-connection", () => ({
  CoordinatorVoiceConnection: class {
    constructor(_audio: unknown, readonly callbacks: ConnectionCallbacks) {}
    start() { this.callbacks.onState(start(this.callbacks) ?? "listening"); }
    stop() { this.callbacks.onState("idle"); }
    setMuted(muted: boolean) { setMuted(muted); }
    enableMicrophone() { enableMicrophone(); }
  },
}));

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
    const panel = screen.getByRole("region", { name: "Voice conversation" });
    act(() => callbacks?.onState("requesting"));
    expect(panel.getAttribute("data-established")).toBe("false");
    act(() => callbacks?.onState("speaking"));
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
    expect(screen.getByTestId("voice-plugin-panel")).toBeTruthy();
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
