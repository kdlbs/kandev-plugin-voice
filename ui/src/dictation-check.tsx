import { useEffect, useState } from "react";
import type { ResolvedEngine } from "./capabilities";
import { IconMicrophone, IconPlayerStopFilled } from "./icons";
import { formatApproxSize, whisperModelConfig } from "./models";
import type { VoiceSettings } from "./settings";
import { t } from "./strings";
import { useDictation } from "./use-dictation";

function usePermission() {
  const [permission, setPermission] = useState<PermissionState>();
  useEffect(() => {
    let active = true;
    let status: PermissionStatus | undefined;
    function update() {
      if (active) setPermission(status?.state);
    }
    // Some browsers support capture but cannot query microphone permissions.
    void navigator.permissions
      ?.query({ name: "microphone" as PermissionName })
      .then((value) => {
        if (!active) return;
        status = value;
        update();
        status.addEventListener("change", update);
      })
      .catch(() => {});
    return () => {
      active = false;
      status?.removeEventListener("change", update);
    };
  }, []);
  return permission;
}

// A one-shot run, isolated from composer insertion, voice commands and auto-send.
export function DictationCheck({
  engine,
  settings,
  touch,
}: {
  engine: ResolvedEngine;
  settings: VoiceSettings;
  touch?: boolean;
}) {
  const permission = usePermission();
  const [attempted, setAttempted] = useState(false);
  const [text, setText] = useState("");
  const { snapshot, start, stop, cancel } = useDictation({
    runScope: "settings-test",
    testEngine: engine,
    onTranscript: setText,
  });
  const { state, error, modelLoad } = snapshot;
  const recording = state === "recording";
  const busy = state !== "idle";
  const blocked = permission === "denied";
  const model = whisperModelConfig(settings.whisperWebModel);
  const name =
    engine === "whisperWeb"
      ? model.label
      : t(engine === "webSpeech" ? "settingsEngineWebSpeech" : "settingsEngineWhisperServer");
  const privacy =
    engine === "whisperWeb"
      ? t("testLocal", { size: formatApproxSize(model.approxBytes) })
      : t(engine === "webSpeech" ? "testBrowser" : "testServer");

  function reset() {
    cancel();
    setAttempted(false);
    setText("");
  }

  useEffect(() => {
    if (!busy) return;
    function hide() {
      if (document.hidden) {
        cancel();
        setAttempted(false);
      }
    }
    document.addEventListener("visibilitychange", hide);
    const timer = recording ? setTimeout(stop, 10000) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", hide);
      clearTimeout(timer);
    };
  }, [busy, recording, stop, cancel]);

  function message() {
    if (blocked || error?.code === "permission-denied") return t("testDenied");
    if (state === "requesting") return t("tooltipRequesting");
    if (recording) return t("testListening");
    if (state === "processing") {
      if (modelLoad.state === "loading") {
        return t("tooltipDownloading", {
          modelLabel: model.label,
          pct: Math.round(modelLoad.progress * 100),
        });
      }
      return t("actionLabelProcessing");
    }
    if (error?.code === "model-load") return t("testModelError");
    if (error?.code === "network" && engine === "webSpeech") return t("testBrowserError");
    if (error?.message === t("errRecordingStart")) return t("testMicError");
    if (error) return error.message;
    if (text) return t("testPassed");
    if (attempted) return t("errNoSpeech");
    return privacy;
  }

  const permissionLabel =
    blocked || error?.code === "permission-denied"
      ? t("testBlocked")
      : text || state === "processing" || error?.code === "model-load"
        ? t("testCaptured")
        : permission === "granted" || (recording && engine !== "webSpeech")
          ? t("testAllowed")
          : t("testPermission");
  const failed = blocked || !!error || (attempted && !busy && !text);
  return (
    <div className="kv-check" data-testid="dictation-check">
      <div className="kv-check-line">
        <div>
          <strong>{name}</strong>
          <div className="kv-help">{permissionLabel}</div>
        </div>
        <button
          type="button"
          className="kv-check-action"
          style={{ minHeight: touch ? 44 : 28, display: "inline-flex", alignItems: "center", gap: 6 }}
          disabled={blocked && !busy}
          data-recording={recording}
          onClick={() => {
            if (recording) return stop();
            if (busy) return reset();
            setAttempted(true);
            setText("");
            start();
          }}
        >
          <span style={{ width: 16, height: 16 }}>
            {recording ? (
              <IconPlayerStopFilled className="kv-icon" />
            ) : (
              <IconMicrophone className="kv-icon" />
            )}
          </span>
          {recording
            ? t("testStop")
            : busy
              ? t("testCancel")
              : attempted
                ? t("testAgain")
                : t("testDictation")}
        </button>
      </div>
      <div role="status" aria-live="polite" className="kv-check-status" data-failed={failed}>
        {message()}
        {text && !busy && !blocked && <p className="kv-check-text">{text}</p>}
      </div>
    </div>
  );
}
