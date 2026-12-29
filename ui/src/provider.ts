import { useEffect, useRef, useState } from "react";
import { host } from "./host";
import { DRAFT_MODEL, getSettings, LIVE_DELAY, type CallModel } from "./settings";

type Status = "ready" | "missing-key" | "untested" | "testing" | "failed";
const listeners = new Set<() => void>();

type Check = { status: Status; hintsRejected?: boolean };
/** Shown at once in the next composer while it checks again. */
const known = new Map<CallModel, Check>();

export function resetProvider() {
  known.clear();
}

async function check(model: CallModel, test: boolean): Promise<Check> {
  const { api, context } = host();
  const workspaceId = context?.getActiveWorkspaceId() || context?.getWorkspaceIds()[0];
  if (!workspaceId || !api.invokeAction) return { status: "failed" };
  let peer: RTCPeerConnection | undefined;
  try {
    let sdp: string | undefined;
    if (test) {
      peer = new RTCPeerConnection();
      peer.addTransceiver("audio", { direction: "sendrecv" });
      peer.createDataChannel("oai-events");
      sdp = (await peer.createOffer()).sdp;
      if (!sdp) return { status: "failed" };
    }
    const { cloudLanguages, vocabulary, liveSpeed } = getSettings();
    const hints = test && model === DRAFT_MODEL
      ? { languages: cloudLanguages, keywords: vocabulary, delay: LIVE_DELAY[liveSpeed] }
      : undefined;
    const result = await api.invokeAction<{ status: Status; hints?: string }>("voice.provider", {
      workspaceId, body: { model: model === "default" ? undefined : model, sdp, hints },
    });
    return { status: result.status, hintsRejected: result.hints === "rejected" };
  } catch {
    return { status: "failed" };
  } finally {
    peer?.close();
  }
}

export function useProvider(model: CallModel, enabled = true) {
  const generation = useRef(0);
  const ownRefresh = useRef<() => void>(undefined);
  const [result, setResult] = useState<({model: CallModel} & Check) | undefined>(() => {
    const last = known.get(model);
    return last && { model, ...last };
  });
  useEffect(() => {
    if (!enabled) return;

    const refresh = () => {
      const request = ++generation.current;
      void check(model, false).then(result => {
        known.set(model, result);
        if (generation.current === request) setResult({model, ...result});
      });
    };
    ownRefresh.current = refresh;
    listeners.add(refresh);
    refresh();
    return () => { generation.current++; listeners.delete(refresh); };
  }, [model, enabled]);
  return {
    status: enabled && result?.model === model ? result.status : "untested",
    hintsRejected: enabled && result?.model === model && !!result.hintsRejected,
    async test() {
      const request = ++generation.current;
      setResult({model, status: "testing"});
      const result = await check(model, true);
      known.set(model, result);
      listeners.forEach(refresh => { if (refresh !== ownRefresh.current) refresh(); });
      if (generation.current === request) setResult({model, ...result});
    },
  };
}
