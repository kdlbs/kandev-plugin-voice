import { host } from "./host";
import { activeVoiceSession } from "./voice-session";

type Scope = { taskId: string; sessionId: string; mode?: "cloud" | "agent" };
type Target = Scope & { start(muted: boolean): void };
const targets = new Set<Target>();
let pending: { mode?: Scope["mode"]; muted: boolean; unsubscribe: () => void; timer: ReturnType<typeof setTimeout> } | undefined;

function selection() {
  return (host().store.getState() as {
    tasks?: { activeTaskId?: string; activeSessionId?: string };
  }).tasks;
}

function selected(scope: Scope) {
  const tasks = selection();
  return tasks?.activeTaskId === scope.taskId && tasks.activeSessionId === scope.sessionId;
}

function escape(event: KeyboardEvent) {
  if (event.key === "Escape") cancelHandoff();
}

export function cancelHandoff() {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending.unsubscribe();
  pending = undefined;
  document.removeEventListener("keydown", escape, true);
  document.removeEventListener("visibilitychange", cancelHandoff);
  window.removeEventListener("pagehide", cancelHandoff);
}

function resume() {
  if (!pending || document.hidden || activeVoiceSession()) return;
  const target = Array.from(targets).find(target => target.mode === pending?.mode && selected(target));
  if (!target) return;
  const { muted } = pending;
  cancelHandoff();
  target.start(muted);
}

// Only a tested, enabled task chat may accept a handoff. Quick Chat and
// task creation have separate lifetimes and must never inherit an open mic.
export function registerLiveTask(target: Target) {
  targets.add(target);
  queueMicrotask(resume);
  return () => { targets.delete(target); };
}

// The provider's history belongs to one task. Close it before allowing
// a replacement composer to open a fresh, independently authorized session.
export function watchLiveTask(scope: Scope, muted: () => boolean, stop: () => void, follow = true) {
  const store = host().store;
  if (!selected(scope)) return;
  const changed = () => {
    if (selected(scope)) return;
    if (follow && !document.hidden && selection()?.activeTaskId) {
      cancelHandoff();
      pending = { mode: scope.mode, muted: muted(), unsubscribe: store.subscribe(() => queueMicrotask(resume)), timer: setTimeout(cancelHandoff, 5000) };
      document.addEventListener("keydown", escape, true);
      document.addEventListener("visibilitychange", cancelHandoff);
      window.addEventListener("pagehide", cancelHandoff);
      queueMicrotask(resume);
    }
    stop();
  };
  return { changed, unsubscribe: store.subscribe(changed) };
}
