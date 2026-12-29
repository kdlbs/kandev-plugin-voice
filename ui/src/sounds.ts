import { getSettings } from "./settings";

let context: AudioContext | undefined;
let stopTimer: ReturnType<typeof setTimeout> | undefined;

function tone(from: number, to: number) {
  if (!getSettings().sounds || typeof AudioContext === "undefined") return;
  try {
    context ??= new AudioContext();
    void context.resume();
    const now = context.currentTime;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.setValueAtTime(from, now);
    oscillator.frequency.exponentialRampToValueAtTime(to, now + 0.09);
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.12);
  } catch {
    // A cue must never interfere with recording.
  }
}

/** A quick restart, such as following a task switch, stays silent. */
export function microphoneSound(live: boolean) {
  if (stopTimer !== undefined) {
    clearTimeout(stopTimer);
    stopTimer = undefined;
    if (live) return;
  }
  if (live) return tone(660, 880);
  stopTimer = setTimeout(() => {
    stopTimer = undefined;
    tone(880, 560);
  }, 120);
}

export function resetSounds() {
  clearTimeout(stopTimer);
  stopTimer = undefined;
  void context?.close().catch(() => {});
  context = undefined;
}
