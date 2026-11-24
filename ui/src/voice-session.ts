import type { CoordinatorVoiceConnection } from "./coordinator-connection";

let active: CoordinatorVoiceConnection | null = null;
const listeners = new Set<() => void>();

export function activeVoiceSession() {
  return active;
}

export function subscribeVoiceSession(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function claimVoiceSession(connection: CoordinatorVoiceConnection): boolean {
  if (active) return false;
  active = connection;
  listeners.forEach((listener) => listener());
  return true;
}

export function releaseVoiceSession(connection: CoordinatorVoiceConnection): void {
  if (active !== connection) return;
  active = null;
  listeners.forEach((listener) => listener());
}

export function stopActiveVoiceSession(): void {
  active?.stop();
}
