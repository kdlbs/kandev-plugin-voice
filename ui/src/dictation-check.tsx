import { VoiceCosts } from "./costs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ResolvedEngine } from "./capabilities";
import { IconMicrophone, IconPlayerStopFilled } from "./icons";
import { formatApproxSize, whisperModelConfig } from "./models";
import type { VoiceSettings } from "./settings";
import { t } from "./strings";
import { TestButton } from "./test-button";
import { useInputMonitor } from "./input-monitor";
import { resolveSpeechLang, resolveWhisperLang } from "./dictation";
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
  compact = false,
}: {
  engine: ResolvedEngine;
  settings: VoiceSettings;
  touch?: boolean;
  compact?: boolean;
}) {
  const permission = usePermission();
  const [attempted, setAttempted] = useState(false);
  const [text, setText] = useState("");
  const source = useRef<MediaStream | null>(null);
  const onCapture = useCallback((stream: MediaStream) => {
    source.current = stream;
  }, []);
  const [speechError, setSpeechError] = useState("");
  const { snapshot, start, stop, cancel } = useDictation({
    costs: useMemo(() => new VoiceCosts({}), []),
    runScope: "settings-test",
    testEngine: engine,
    onCapture,
    onSpeechError: setSpeechError,
    onTranscript: setText,
  });
  const { state, error, modelLoad } = snapshot;
  const recording = state === "recording";
  const { reading, clear } = useInputMonitor(recording, source);
  const { peak, level } = reading;
  const language =
    engine === "webSpeech"
      ? resolveSpeechLang(settings.language)
      : (engine === "whisperWeb" && resolveWhisperLang(settings.language)) || t("settingsEngineAuto");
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
    if (speechError === "service-not-allowed") return t("testServiceDenied");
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
    if (error && error.code !== "no-speech") return error.message;
    if (text) return t("testPassed");
    if (attempted) {
      if (peak === undefined) return t("testUnknown");
      if (peak <= -85) return t("testSilent");
      if (peak < -50) return t("testQuiet");
      if (engine === "webSpeech") return t("testUnrecognized");
      return t("errNoSpeech");
    }
    return privacy;
  }

  const permissionLabel =
    blocked ||
    speechError === "not-allowed" ||
    (engine !== "webSpeech" && error?.code === "permission-denied")
      ? t("testBlocked")
      : text || (peak !== undefined && peak > -85)
        ? t("testCaptured")
        : permission === "granted" || (recording && engine !== "webSpeech")
          ? t("testAllowed")
          : t("testPermission");
  const failed = blocked || !!error || (attempted && !busy && !text);
  return (
    <div
      data-testid="dictation-check"
      style={{ display: "grid", gap: 10, paddingBlock: compact ? 12 : 16, fontSize: 13, minWidth: 0 }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: compact ? "flex-start" : "space-between",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        {!compact && (
          <div>
            <strong style={{ fontWeight: 500 }}>{name}</strong>
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 3 }}>
              {permissionLabel}
            </div>
          </div>
        )}
        <TestButton
          touch={touch}
          recording={recording}
          disabled={blocked && !busy}
          onClick={() => {
            if (recording) return stop();
            if (busy) return reset();
            clear();
            source.current = null;
            setSpeechError("");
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
                : t(compact ? "modeTestTranscription" : "testDictation")}
        </TestButton>
        {compact && (attempted || blocked) && <span className="kv-help">{permissionLabel}</span>}
      </div>
      {recording && level !== undefined && (
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <span>{t("testInput")}</span>
          <div
            role="meter"
            aria-label={t("testInput")}
            aria-valuemin={-100}
            aria-valuemax={0}
            aria-valuenow={level}
            style={{ flex: 1, height: 6, borderRadius: 6, overflow: "hidden", background: "var(--border)" }}
          >
            <div
              style={{
                height: "100%",
                background: "var(--primary)",
                width: Math.max(0, 100 + level * 1.5) + "%",
                transition: "width 80ms linear",
              }}
            />
          </div>
        </div>
      )}
      {(!compact || attempted || blocked) && (
        <div
          role="status"
          aria-live="polite"
          style={{
            fontSize: 13,
            lineHeight: 1.5,
            color: failed ? "var(--destructive)" : "var(--muted-foreground)",
          }}
        >
          {message()}
          {text && !busy && !blocked && (
            <p style={{ marginTop: 6, color: "var(--foreground)", overflowWrap: "anywhere" }}>{text}</p>
          )}
        </div>
      )}
      {attempted && (
        <details style={{ fontSize: 12, color: "var(--muted-foreground)", overflowWrap: "anywhere" }}>
          <summary style={{ cursor: "pointer", minHeight: touch ? 44 : 24 }}>{t("testDetails")}</summary>
          <div>
            {t("testDevice")} · {reading.device || t("testDefault")}
          </div>
          <div>
            {t("testPeak")} · {peak === undefined ? reading.failure || t("testNoMeter") : peak + " dBFS"}
          </div>
          <div>
            {t("settingsLanguageLabel")} · {language}
          </div>
          {engine === "webSpeech" && (
            <>
              {!busy && !text && (
                <div>
                  {t("testService")} · {speechError || t("testEmpty")}
                </div>
              )}
              <p style={{ marginTop: 6 }}>{t("testMonitorHint")}</p>
            </>
          )}
        </details>
      )}
    </div>
  );
}
