import { maybeHost } from "./host";
/**
 * Routes the dictation keyboard shortcut to one composer.
 *
 * Several composers can be mounted at once (a task chat behind an open
 * task-create dialog, Quick Chat beside a session). The shortcut has to reach
 * the one the user is actually looking at, which is the one whose composer
 * holds focus. When nothing composer-like has focus we fall back to the most
 * recently mounted action, so the shortcut still works right after a dialog
 * opens and before the user has clicked into the field.
 */

export type RegisteredAction = {
  /** The element the action renders into, used to test focus containment. */
  element: HTMLElement | null;
  /** False while the action is disabled or its engine is unavailable. */
  usable: () => boolean;
  toggle: () => void;
  mode?: "device" | "cloud";
  shortcut?: boolean;
  resume?: () => void;
  cancel?: () => void;
  surface?: string;
  taskId?: string | null;
  sessionId?: string | null;
};

const actions: RegisteredAction[] = [];

export function registerAction(action: RegisteredAction): () => void {
  actions.push(action);
  queueMicrotask(followFocus);
  return () => {
    const index = actions.indexOf(action);
    if (index >= 0) actions.splice(index, 1);
    if (owner === action) {
      owner = undefined;
      queueMicrotask(followFocus);
    }
  };
}

export function resetActions(): void {
  owner?.cancel?.();
  stopFollowing();
  actions.length = 0;
}

/**
 * How many ancestors above `element` you must climb before reaching one that
 * also contains `target`. Infinity when they share no ancestor. This is a
 * DOM-generic proximity measure on purpose: keying off kandev's own class
 * names or wrapper markup would break the shortcut the next time the composer
 * is restyled.
 */
function ancestorDistance(element: HTMLElement | null, target: Element): number {
  let node: HTMLElement | null = element;
  let distance = 0;
  while (node) {
    if (node.contains(target)) return distance;
    node = node.parentElement;
    distance++;
  }
  return Number.POSITIVE_INFINITY;
}

/** Exposed for tests; production code goes through `toggleFocusedAction`. */
export function selectTargetAction(activeElement: Element | null, mode?: RegisteredAction["mode"]): RegisteredAction | null {
  const visible = actions.filter(({ element }) =>
    element?.isConnected && !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
    (typeof element.checkVisibility !== "function" || element.checkVisibility()));
  const creation = visible.filter(action => action.surface === "task-create" || action.surface === "new-session");
  const active = activeTask();
  const candidates = creation.length ? creation : visible.filter(action =>
    action.surface !== "task-chat" || !active?.activeTaskId ||
    (action.taskId === active.activeTaskId && (!active.activeSessionId || action.sessionId === active.activeSessionId)));
  const usable = candidates.filter(action => action.usable() && (mode ? action.mode === mode : action.shortcut !== false));
  if (usable.length === 0) return null;

  if (activeElement) {
    let best: RegisteredAction | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    // Iterate newest-first so the most recently mounted composer wins a tie,
    // which is what an opening dialog should do to the page behind it.
    for (let i = usable.length - 1; i >= 0; i--) {
      const candidate = usable[i];
      if (!candidate) continue;
      const distance = ancestorDistance(candidate.element, activeElement);
      if (distance < bestDistance) {
        best = candidate;
        bestDistance = distance;
      }
    }
    if (best) return best;
  }
  return usable[usable.length - 1] ?? null;
}

export function toggleFocusedAction(): boolean {
  const active = typeof document === "undefined" ? null : document.activeElement;
  const target = selectTargetAction(active);
  if (!target) return false;
  target.toggle();
  return true;
}

// Keep the user's toggle across composer replacements, never the audio. Each
// composer owns its own controller, so old callbacks cannot cross a handoff.
function activeTask() {
  const state = maybeHost()?.store.getState() as { tasks?: { activeTaskId?: string; activeSessionId?: string } } | undefined;
  return state?.tasks;
}

let unsubscribe: (() => void) | undefined;
let following = false;
let followingMode: RegisteredAction["mode"];
let owner: RegisteredAction | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;

export function stopFollowing() {
  unsubscribe?.();
  unsubscribe = undefined;
  following = false;
  owner = undefined;
  clearTimeout(expiry);
  document.removeEventListener("focusin", followFocus);
  document.removeEventListener("visibilitychange", onVisibility);
}

function onVisibility() {
  if (!document.hidden) return;
  owner?.cancel?.();
  stopFollowing();
}

export function followAction(action: RegisteredAction) {
  if (owner !== action) owner?.cancel?.();
  clearTimeout(expiry);
  let previous = activeTask();
  unsubscribe ??= maybeHost()?.store.subscribe(() => {
    const next = activeTask();
    if (previous?.activeTaskId !== next?.activeTaskId || previous?.activeSessionId !== next?.activeSessionId) {
      previous = next;
      queueMicrotask(followFocus);
    }
  });
  following = true;
  followingMode = action.mode;
  owner = action;
  document.addEventListener("focusin", followFocus);
  document.addEventListener("visibilitychange", onVisibility);
}

function followFocus() {
  if (!following) return;
  const target = selectTargetAction(document.activeElement, followingMode);
  if (target === owner) return;
  owner?.cancel?.();
  owner = undefined;
  clearTimeout(expiry);
  if (!target?.resume) {
    // Allow time for a sidebar navigation to mount the replacement chat.
    expiry = setTimeout(stopFollowing, 5000);
    return;
  }
  owner = target;
  target.resume();
}
