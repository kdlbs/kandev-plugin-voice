import { useEffect, useState, type RefObject } from "react";

export type InputReading = {
  device?: string;
  level?: number;
  peak?: number;
  failure?: string;
};

// For local and server dictation, observe the recorder's own stream. Browser
// speech owns its input, so sample the browser default separately for comparison.
export function useInputMonitor(recording: boolean, source: RefObject<MediaStream | null>) {
  const [reading, setReading] = useState<InputReading>({});
  useEffect(() => {
    if (!recording || typeof AudioContext === "undefined") return;
    let closed = false;
    let owned: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let context: AudioContext | undefined;
    function cleanup() {
      closed = true;
      clearInterval(timer);
      owned?.getTracks().forEach((track) => track.stop());
      void context?.close();
    }
    async function monitor() {
      const existing = source.current;
      if (!existing && !navigator.mediaDevices?.getUserMedia) return;
      context = new AudioContext();
      const stream = existing ?? (await navigator.mediaDevices.getUserMedia({ audio: true }));
      if (!existing) {
        if (closed) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        owned = stream;
      }
      const device = stream.getAudioTracks()[0]?.label;
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      if (context.state === "suspended") await context.resume();
      if (closed) return;
      let peak = -100;
      timer = setInterval(() => {
        if (context?.state !== "running") return;
        analyser.getFloatTimeDomainData(data);
        const power = data.reduce((sum, sample) => sum + sample * sample, 0) / data.length;
        const level = Math.max(-100, Math.round(10 * Math.log10(power)));
        peak = Math.max(peak, level);
        setReading({ device, level, peak });
      }, 80);
    }
    void monitor().catch((error) => {
      if (closed) return;
      setReading({ failure: error instanceof Error ? error.name : "unavailable" });
      cleanup();
    });
    return cleanup;
  }, [recording, source]);
  return { reading, clear: () => setReading({}) };
}
