import { host } from "./host";
import type { CoordinatorVoiceConnection } from "./coordinator-connection";
import { activeVoiceSession } from "./voice-session";

type Scope = { taskId: string; sessionId: string; mode?: "cloud" | "agent" };
/** `connection` is still open, with what was said since the last task waiting in it. */
type Target = Scope & { start(muted: boolean, connection?: CoordinatorVoiceConnection): void };
const targets = new Set<Target>();
let pending: { connection?: CoordinatorVoiceConnection; mode?: Scope["mode"]; muted: boolean; unsubscribe: () => void; timer: ReturnType<typeof setTimeout> } | undefined;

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
  const connection = pending?.connection;
  clearPending();
  connection?.stop();
}

/** The user let go of the shortcut between two tasks. */
export function releaseHandoff(mode?: Scope["mode"]) {
  if (!pending?.connection || pending.mode !== mode) return;
  if (mode === "cloud") pending.connection.finish();
  else pending.connection.setPaused(true);
}

function clearPending() {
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
  const { muted, connection } = pending;
  clearPending();
  target.start(muted, connection);
}

// Only a tested, enabled task chat may accept a handoff. Quick Chat and
// task creation have separate lifetimes and must never inherit an open mic.
export function registerLiveTask(target: Target) {
  targets.add(target);
  queueMicrotask(resume);
  return () => { targets.delete(target); };
}

// Work belongs to one task. The connection lets go of it before the next
// composer may continue; if it cannot, that composer opens a fresh one.
export function watchLiveTask(scope: Scope, muted: () => boolean, connection: CoordinatorVoiceConnection, follow = true) {
  const store = host().store;
  if (!selected(scope)) return;
  const changed = () => {
    if (selected(scope)) return;
    if (!document.hidden && connection.release()) return;
    if (follow && !document.hidden && selection()?.activeTaskId) {
      cancelHandoff();
      const moved = connection.detach();
      pending = { connection: moved ? connection : undefined, mode: scope.mode, muted: muted(), unsubscribe: store.subscribe(() => queueMicrotask(resume)), timer: setTimeout(cancelHandoff, 5000) };
      document.addEventListener("keydown", escape, true);
      document.addEventListener("visibilitychange", cancelHandoff);
      window.addEventListener("pagehide", cancelHandoff);
      queueMicrotask(resume);
      if (moved) return;
    }
    connection.stop();
  };
  return { changed, unsubscribe: store.subscribe(changed) };
}
