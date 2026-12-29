import type { PluginActionElement, PluginActionProps } from "@kdlbs/plugin-sdk";

/**
 * Hold-to-talk claims the pointer on pointerdown. Without capture, any drift
 * across the button's bounds — a small finger shift, a soft-keyboard reflow,
 * an OS gesture handoff — fires pointerleave and cuts the sentence short.
 */
function safePointerCapture(target: PluginActionElement, pointerId: number): void {
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // Older WebKit throws InvalidPointerId after releasing implicit capture.
    // Worst case we fall back to the pre-capture behaviour.
  }
}

export function safePointerRelease(target: PluginActionElement, pointerId: number): void {
  try {
    if (typeof target.hasPointerCapture === "function" && !target.hasPointerCapture(pointerId)) {
      return;
    }
    target.releasePointerCapture(pointerId);
  } catch {
    // Safari can throw when capture was already released.
  }
}

export function buildHoldHandlers(start: () => void, stop: () => void, activePointerId: { current: number | null }) {
  type ActionPointerEvent = Parameters<NonNullable<PluginActionProps["onPointerDown"]>>[0];
  const finish = (e: ActionPointerEvent, release: boolean) => {
    if (activePointerId.current !== e.pointerId) return;
    activePointerId.current = null;
    if (release) safePointerRelease(e.currentTarget, e.pointerId);
    stop();
  };

  return {
    onPointerDown: (e: ActionPointerEvent) => {
      if (activePointerId.current !== null) return;
      e.preventDefault();
      safePointerCapture(e.currentTarget, e.pointerId);
      activePointerId.current = e.pointerId;
      start();
    },
    onPointerUp: (e: ActionPointerEvent) => {
      e.preventDefault();
      finish(e, true);
    },
    onPointerCancel: (e: ActionPointerEvent) => {
      finish(e, true);
    },
    onLostPointerCapture: (e: ActionPointerEvent) => {
      finish(e, false);
    },
  };
}
