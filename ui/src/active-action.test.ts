import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearHost } from "./host";
import { installFakeHost } from "./test-host";
import { followAction, registerAction, resetActions, selectTargetAction, toggleFocusedAction } from "./active-action";

function mountAction(options: { usable?: boolean } = {}) {
  const container = document.createElement("div");
  const input = document.createElement("input");
  container.appendChild(input);
  document.body.appendChild(container);
  const toggle = vi.fn();
  const unregister = registerAction({
    element: container,
    usable: () => options.usable !== false,
    toggle,
  });
  return { container, input, toggle, unregister };
}

beforeEach(() => {
  resetActions();
  document.body.innerHTML = "";
});

describe("selectTargetAction", () => {
  it("returns nothing when no composer is mounted", () => {
    expect(selectTargetAction(null)).toBeNull();
  });

  it("skips an action whose composer is disabled", () => {
    mountAction({ usable: false });

    expect(selectTargetAction(null)).toBeNull();
  });

  it("targets the composer that holds focus, not the most recent one", () => {
    const first = mountAction();
    mountAction();

    const target = selectTargetAction(first.input);

    expect(target?.toggle).toBe(first.toggle);
  });

  it("falls back to the most recently mounted composer when focus is elsewhere", () => {
    mountAction();
    const second = mountAction();
    const unrelated = document.createElement("button");
    document.body.appendChild(unrelated);

    const target = selectTargetAction(unrelated);

    expect(target?.toggle).toBe(second.toggle);
  });

  it("prefers the nearest enclosing composer when one is nested inside another", () => {
    const outer = mountAction();
    const innerContainer = document.createElement("div");
    const innerInput = document.createElement("input");
    innerContainer.appendChild(innerInput);
    outer.container.appendChild(innerContainer);
    const innerToggle = vi.fn();
    registerAction({ element: innerContainer, usable: () => true, toggle: innerToggle });

    expect(selectTargetAction(innerInput)?.toggle).toBe(innerToggle);
  });
});

describe("toggleFocusedAction", () => {
  it("toggles the focused composer and reports that it claimed the keypress", () => {
    const action = mountAction();
    action.input.focus();

    expect(toggleFocusedAction()).toBe(true);
    expect(action.toggle).toHaveBeenCalledTimes(1);
  });

  it("declines the keypress when no composer can take it", () => {
    expect(toggleFocusedAction()).toBe(false);
  });

  it("stops targeting an unmounted composer", () => {
    const action = mountAction();
    action.unregister();

    expect(toggleFocusedAction()).toBe(false);
    expect(action.toggle).not.toHaveBeenCalled();
  });
});

it("reaches Quick Chat in front of an open task", () => {
  installFakeHost({ store: { getState: () => ({ tasks: { activeTaskId: "open", activeSessionId: "1" } }), subscribe: () => () => {} } });
  const add = (taskId: string, dialog = false) => {
    const parent = document.createElement("div");
    if (dialog) parent.setAttribute("role", "dialog");
    const field = document.createElement("input");
    const element = document.createElement("div");
    parent.append(field, element);
    document.body.append(parent);
    const action = { element, surface: "task-chat", taskId, sessionId: "1", usable: () => true, toggle: vi.fn() };
    registerAction(action);
    return { action, field };
  };
  const quick = add("quick", true);
  const task = add("open");
  expect(selectTargetAction(quick.field)).toBe(quick.action);
  expect(selectTargetAction(task.field)).toBe(task.action);
  expect(selectTargetAction(null)).toBe(task.action);
  resetActions();
  clearHost();
});

it("follows into a phone composer whose tools menu is closed", async () => {
  const state = { tasks: { activeTaskId: "a", activeSessionId: "1" } };
  const listeners = new Set<() => void>();
  installFakeHost({ store: { getState: () => state, subscribe: (cb) => { listeners.add(cb); return () => listeners.delete(cb); } } });
  const closed = (taskId: string) => {
    const action = {
      element: document.createElement("div"), surface: "task-chat", taskId, sessionId: "1",
      usable: () => true, toggle: vi.fn(), resume: vi.fn(), cancel: vi.fn(), park: vi.fn(() => ({ cancel: vi.fn() })),
    };
    registerAction(action);
    return action;
  };
  const first = closed("a");
  const second = closed("b");
  followAction(first);
  document.dispatchEvent(new FocusEvent("focusin"));
  expect(first.park).not.toHaveBeenCalled();
  state.tasks = { activeTaskId: "b", activeSessionId: "1" };
  listeners.forEach((listener) => listener());
  await Promise.resolve();
  expect(first.park).toHaveBeenCalledOnce();
  expect(second.resume).toHaveBeenCalledExactlyOnceWith(first.park.mock.results[0]!.value);
  resetActions();
  clearHost();
});

it("transfers listening into Create Task and back without two active recordings", async () => {
  const mount = (surface: string) => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    const action = { element, surface, usable: () => true, toggle: vi.fn(), resume: vi.fn(), cancel: vi.fn() };
    return {action, remove: registerAction(action)};
  };
  const chat = mount("task-chat");
  followAction(chat.action);
  const dialog = mount("task-create");
  await Promise.resolve();
  expect(chat.action.cancel).toHaveBeenCalledOnce();
  expect(dialog.action.resume).toHaveBeenCalledOnce();
  dialog.remove();
  await Promise.resolve();
  expect(chat.action.resume).toHaveBeenCalledOnce();
  resetActions();
});
