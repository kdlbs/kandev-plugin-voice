import { useEffect, useRef, useState } from "react";
import { host } from "./host";
import type { RealtimeModel } from "./settings";

type Status = "ready" | "missing-key" | "untested" | "testing" | "failed";
const listeners = new Set<() => void>();

async function check(model: RealtimeModel, test: boolean): Promise<Status> {
  const { api, context } = host();
  const workspaceId = context?.getActiveWorkspaceId() || context?.getWorkspaceIds()[0];
  if (!workspaceId || !api.invokeAction) return "failed";
  let peer: RTCPeerConnection | undefined;
  try {
    let sdp: string | undefined;
    if (test) {
      peer = new RTCPeerConnection();
      peer.addTransceiver("audio", { direction: "sendrecv" });
      peer.createDataChannel("oai-events");
      sdp = (await peer.createOffer()).sdp;
      if (!sdp) return "failed";
    }
    const result = await api.invokeAction<{ status: Status }>("voice.provider", {
      workspaceId, body: { model: model === "default" ? undefined : model, sdp },
    });
    return result.status;
  } catch {
    return "failed";
  } finally {
    peer?.close();
  }
}

export function useProvider(model: RealtimeModel, enabled = true) {
  const generation = useRef(0);
  const ownRefresh = useRef<() => void>(undefined);
  const [result, setResult] = useState<{model: RealtimeModel; status: Status}>();
  useEffect(() => {
    if (!enabled) return;

    const refresh = () => {
      const request = ++generation.current;
      void check(model, false).then(status => {
        if (generation.current === request) setResult({model, status});
      });
    };
    ownRefresh.current = refresh;
    listeners.add(refresh);
    refresh();
    return () => { generation.current++; listeners.delete(refresh); };
  }, [model, enabled]);
  return {
    status: enabled && result?.model === model ? result.status : "untested",
    async test() {
      const request = ++generation.current;
      setResult({model, status: "testing"});
      const status = await check(model, true);
      listeners.forEach(refresh => { if (refresh !== ownRefresh.current) refresh(); });
      if (generation.current === request) setResult({model, status});
    },
  };
}
