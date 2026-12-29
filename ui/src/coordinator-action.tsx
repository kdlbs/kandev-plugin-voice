import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PluginActionProps } from "@kdlbs/plugin-sdk";
import { CoordinatorVoiceConnection, type CoordinatorVoiceState, type VoiceCallbacks } from "./coordinator-connection";
import { host, maybeHost, type NativeVoiceActions, type PluginComposerCapability } from "./host";
import type { RealtimeModel, RealtimeVoice } from "./settings";
import { IconMicrophone, IconMicrophoneOff, IconPlayerStopFilled, IconWaveform, IconWriting } from "./icons";
import { t, type StringKey } from "./strings";
import { cancelHandoff, registerLiveTask, watchLiveTask } from "./live-task";
import { registerAction, type RegisteredAction } from "./active-action";
import { buildHoldHandlers } from "./hold-pointer";
import { microphoneSound } from "./sounds";
import { activeVoiceSession, claimVoiceSession, releaseVoiceSession, subscribeVoiceSession } from "./voice-session";

const STATUS: Record<Exclude<CoordinatorVoiceState, "idle">, StringKey> = {
  "checking-access": "voiceStarting",
  "awaiting-microphone": "chatVoiceAwaitingMicrophone",
  requesting: "coordinatorVoiceRequesting",
  // Connecting is one step to the user. Failures name the exact stage.
  preparing: "voiceStarting",
  signaling: "voiceStarting",
  connecting: "voiceStarting",
  initializing: "voiceStarting",
  finishing: "voiceFinishing",
  switching: "voiceSwitching",
  listening: "coordinatorVoiceListening",
  processing: "coordinatorVoiceProcessing",
  waiting: "coordinatorVoiceWaiting",
  "preparing-reply": "coordinatorVoicePreparingReply",
  speaking: "coordinatorVoiceSpeaking",
  "playback-blocked": "coordinatorVoicePlayRequired",
};

const MUTED_STATUS: Partial<Record<CoordinatorVoiceState, StringKey>> = {
  listening: "coordinatorVoiceMuted",
  waiting: "coordinatorVoiceWaitingMuted",
  speaking: "coordinatorVoiceSpeakingMuted",
};

const ESTABLISHED = new Set<CoordinatorVoiceState>([
  "listening", "processing", "waiting", "preparing-reply", "speaking", "playback-blocked",
]);

type Caption = { text: string; newTextAt: number };

function updateCaption(previous: Caption, text: string): Caption {
  if (text === previous.text) return previous;
  if (text.startsWith(previous.text)) return { text, newTextAt: previous.text.length };
  // At the transcript cap, the oldest text rolls off. Animate only the new
  // suffix. A provider correction replaces text without animating it again.
  for (let overlap = Math.min(previous.text.length, text.length - 1); overlap >= 16; overlap--) {
    if (text.startsWith(previous.text.slice(-overlap))) return { text, newTextAt: overlap };
  }
  return { text, newTextAt: text.length };
}

export function CoordinatorVoiceAction({
  coordinator,
  scope,
  disabled,
  touch,
  voice,
  model,
  draft,
  spokenReplies = true,
  followTasks = false,
  mode,
  showActiveLabel = false,
  onRunningChange,
  surface,
  holdToTalk = false,
  sendWhenFinished = false,
}: {
  coordinator: NativeVoiceActions;
  scope: { taskId: string; sessionId: string };
  disabled: boolean;
  touch: boolean;
  voice: RealtimeVoice;
  model?: RealtimeModel;
  draft?: PluginComposerCapability;
  spokenReplies?: boolean;
  followTasks?: boolean;
  mode?: "cloud" | "agent";
  showActiveLabel?: boolean;
  onRunningChange?: (active: boolean) => void;
  surface?: string;
  /** Applies to the shortcut, and to the dictation button. */
  holdToTalk?: boolean;
  sendWhenFinished?: boolean;
}) {
  const [state, setState] = useState<CoordinatorVoiceState>("idle");
  const [caption, setCaption] = useState<Caption>({ text: "", newTextAt: 0 });
  const [error, setError] = useState("");
  const [muted, setMuted] = useState(false);
  const [micLive, setMicLive] = useState(false);
  const [betweenPresses, setBetweenPresses] = useState(false);
  const [askingPermission, setAskingPermission] = useState(false);
  const launcherRef = useRef<HTMLDivElement>(null);
  const holdPointer = useRef<number | null>(null);
  const [resumingDraft, setResumingDraft] = useState(false);
  const watch = useRef<ReturnType<typeof watchLiveTask>>(undefined);
  const [textOnly, setTextOnly] = useState(false);
  const mutedRef = useRef(false);
  const audio = useRef<HTMLAudioElement>(null);
  const captionSlot = useRef<HTMLParagraphElement>(null);
  const active = useRef<CoordinatorVoiceConnection | null>(null);
  const globalSession = useSyncExternalStore(subscribeVoiceSession, activeVoiceSession);
  const stop = useCallback(() => active.current?.stop(), []);
  const running = state !== "idle";
  useLayoutEffect(() => {
    onRunningChange?.(running);
    return () => onRunningChange?.(false);
  }, [running, onRunningChange]);
  const established = ESTABLISHED.has(state);
  const reconnecting = resumingDraft && running && !established && state !== "awaiting-microphone";
  const visibleCaption = (textOnly || state === "speaking" || state === "playback-blocked") ? caption : undefined;
  // A granted permission resolves at once. Only explain a prompt that stays.
  useEffect(() => {
    if (state !== "requesting") return;
    const timer = setTimeout(() => setAskingPermission(true), 700);
    return () => {
      clearTimeout(timer);
      setAskingPermission(false);
    };
  }, [state]);
  const status = reconnecting ? t("modeCloudReconnecting")
    : draft && state === "listening" && !muted ? t("liveDraftListening")
    : betweenPresses && state === "listening" ? t("voiceHoldToSpeak")
    : running ? t((muted && MUTED_STATUS[state]) || STATUS[state]) : "";
  useLayoutEffect(() => {
    const slot = captionSlot.current;
    if (slot && visibleCaption) slot.scrollTop = textOnly ? 0 : slot.scrollHeight;
  }, [visibleCaption, textOnly]);
  const connection = active.current;
  const toggleMute = useCallback(() => {
    if (!connection || connection !== active.current) return;
    const next = !mutedRef.current;
    connection.setMuted(next);
    mutedRef.current = next;
    setMuted(next);
  }, [connection]);
  const supported = window.isSecureContext &&
    typeof window.RTCPeerConnection === "function" &&
    typeof navigator.mediaDevices?.getUserMedia === "function";

  useLayoutEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") stop();
    };
    const visibilityChange = () => {
      if (document.hidden) stop();
    };
    document.addEventListener("keydown", keyDown, true);
    document.addEventListener("visibilitychange", visibilityChange);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("keydown", keyDown, true);
      document.removeEventListener("visibilitychange", visibilityChange);
      window.removeEventListener("pagehide", stop);
      watch.current?.changed();
      stop();
    };
  }, [stop]);

  const start = (initiallyMuted: boolean, source: "manual" | "handoff", moved?: CoordinatorVoiceConnection) => {
    if (!supported || disabled || !audio.current || activeVoiceSession()) {
      moved?.stop();
      return;
    }
    cancelHandoff();
    setResumingDraft(!!draft && source === "handoff" && !moved);
    setTextOnly(!draft && !spokenReplies);
    setCaption({ text: "", newTextAt: 0 });
    setError("");
    setBetweenPresses(!!moved?.isPaused);
    let quiet = !!moved;
    const callbacks: VoiceCallbacks = {
      draft,
      checkAvailable: coordinator.checkAvailable?.bind(coordinator),
      ask: (question, signal) => coordinator.ask(question, signal),
      getActivity: coordinator.getActivity?.bind(coordinator),
      interrupt: coordinator.interrupt?.bind(coordinator),
      onState: (next) => {
        if (next === "idle") {
          watch.current?.unsubscribe();
          watch.current = undefined;
          active.current = null;
          releaseVoiceSession(connection);
          setMicLive(false);
          setBetweenPresses(false);
          mutedRef.current = false;
          setMuted(false);
        }
        setState(next);
      },
      onError: setError,
      onMicrophone: (live) => {
        setMicLive(live);
        // The microphone never went off while moving between tasks.
        if (!quiet) microphoneSound(live);
        quiet = false;
      },
      onFinished: ({ unsent, byCommand }) => {
        if (!draft || !unsent || byCommand || !latest.current.sendWhenFinished) return;
        // Let the composer take in the last words before it reads the draft.
        requestAnimationFrame(() => {
          void draft.submit().then((result) => {
            if (result.status !== "submitted") maybeHost()?.toast.error(t("draftBlocked"));
          });
        });
      },
      onCaption: (text) => setCaption((previous) => updateCaption(previous, text)),
    };
    const connection = moved ?? new CoordinatorVoiceConnection(audio.current, callbacks, scope, voice, model, spokenReplies);
    if (!claimVoiceSession(connection)) return;
    active.current = connection;
    watch.current = watchLiveTask({ ...scope, mode }, () => mutedRef.current, connection, followTasks);
    if (initiallyMuted) {
      mutedRef.current = true;
      setMuted(true);
      connection.setMuted(true);
    }
    if (moved) moved.attach(audio.current, callbacks, scope);
    else void connection.start();
  };
  // Stopping dictation keeps the last words. A second click stops at once.
  const end = () => {
    if (draft && state !== "finishing") active.current?.finish();
    else stop();
  };
  const toggle = () => active.current ? end() : start(false, "manual");
  const startedByPress = useRef(false);
  const press = () => {
    const current = active.current;
    startedByPress.current = !current;
    if (!current) start(false, "manual");
    else if (draft) current.resume();
    else {
      current.setPaused(false);
      setBetweenPresses(false);
    }
  };
  const releasePress = (tap: boolean) => {
    if (tap && startedByPress.current) stop();
    else if (draft) active.current?.finish();
    else if (active.current) {
      active.current.setPaused(true);
      setBetweenPresses(true);
    }
  };

  useLayoutEffect(() => {
    if (followTasks && supported && !disabled) {
      return registerLiveTask({ ...scope, mode, start: (muted, connection) => start(muted, "handoff", connection) });
    }
  });

  const { Action, Button, Popover, PopoverAnchor, PopoverContent } = host().ui as {
    Action?: React.ComponentType<PluginActionProps>;
    Button: React.ComponentType<Record<string, unknown>>;
    Popover?: React.ComponentType<Record<string, unknown>>;
    PopoverAnchor?: React.ComponentType<Record<string, unknown>>;
    PopoverContent?: React.ComponentType<Record<string, unknown>>;
  };
  const latest = useRef({ toggle, press, releasePress, holdToTalk, sendWhenFinished, usable: false });
  useLayoutEffect(() => {
    if (!mode) return;
    const entry: RegisteredAction = {
      element: launcherRef.current,
      mode,
      surface,
      taskId: scope.taskId,
      sessionId: scope.sessionId,
      usable: () => latest.current.usable,
      toggle: () => latest.current.toggle(),
      holdToTalk: () => latest.current.holdToTalk,
      press: () => latest.current.press(),
      release: (tap) => latest.current.releasePress(tap),
      running: () => !!active.current,
      cancel: stop,
    };
    return registerAction(entry);
  }, [mode, surface, scope.taskId, scope.sessionId, stop]);
  const label = t(running ? "chatVoiceStop" : draft ? "modeCloud" : "chatVoiceStart");
  const otherSessionActive = globalSession !== null && globalSession !== active.current;
  const tooltip = !window.isSecureContext ? t("unavailableInsecure")
    : !supported ? t("coordinatorVoiceBrowser")
    : otherSessionActive ? t("chatVoiceAlreadyActive")
    : running ? `${status}. ${label}.` : holdToTalk && draft ? t("tooltipHold", { tooltip: label }) : label;
  const testId = draft ? "voice-plugin-cloud-live" : "voice-plugin-chat-voice";
  const icon = running
    ? <IconPlayerStopFilled className="kv-icon kv-icon--stop" />
    : draft ? <IconWriting className="kv-icon" /> : <IconWaveform className="kv-icon" />;
  const cannotStart = !running && (!supported || disabled || otherSessionActive);
  useLayoutEffect(() => {
    latest.current = { toggle, press, releasePress, holdToTalk, sendWhenFinished, usable: running || !cannotStart };
  });
  const pointer = draft && holdToTalk ? buildHoldHandlers(press, () => releasePress(false), holdPointer) : undefined;
  const busy = running && !(draft && micLive) && state !== "listening" && state !== "speaking" && state !== "playback-blocked";
  const muteLabel = t(muted ? "coordinatorVoiceUnmute" : "coordinatorVoiceMute");
  const MuteIcon = muted ? IconMicrophoneOff : IconMicrophone;

  const activeText = showActiveLabel && running
    ? (draft && (micLive || state === "listening") ? t("modeLiveDraft") : status)
    : undefined;

  const launcher = (
    <div className="kv-action kv-coordinator-action" data-active={!!activeText} data-touch={touch} ref={launcherRef}>
      {typeof Action === "function" ? (
        <Action
          key="control"
          label={label}
          tooltip={tooltip}
          icon={icon}
          text={activeText}
          tone={(draft ? micLive || state === "listening" : state === "listening") ? "danger" : "neutral"}
          pressed={running}
          busy={busy}
          disabled={cannotStart}
          data-testid={testId}
          data-state={state}
          onClick={pointer ? undefined : toggle}
          {...pointer}
        />
      ) : (
        <Button
          key="control"
          type="button"
          variant="ghost"
          size="icon"
          className={touch ? "kv-btn kv-btn--touch" : "kv-btn"}
          title={tooltip}
          aria-label={label}
          aria-pressed={running}
          aria-busy={busy}
          disabled={cannotStart}
          data-testid={testId}
          data-state={state}
          onClick={pointer ? undefined : toggle}
          {...pointer}
        >
          {activeText && <span key="text" className="kv-active-label">{activeText}</span>}
          {activeText ? <span key="icon" className="kv-active-icon">{icon}</span> : icon}
        </Button>
      )}
      <audio
        key="audio"
        className="kv-conversation-audio"
        aria-label={t("coordinatorVoiceAudio")}
        ref={audio}
      />
    </div>
  );

  const play = () => {
    void audio.current?.play().catch(() => {
      maybeHost()?.toast.error(t("coordinatorVoicePlayRequired"));
    });
  };
  // Starting takes a moment, not a decision, so it stays inside the button.
  // Open the panel for a conversation, a permission request or an error.
  const panel = (error || state === "awaiting-microphone" || askingPermission || (!draft && established)) && (
    <section className="kv-voice-panel" role="region" aria-label={t("chatVoicePanel")} data-testid="voice-plugin-panel" data-established={established}>
      <header key="status" className="kv-voice-panel-status">
        <span key="icon" aria-hidden="true" className="kv-voice-panel-icon" data-state={state} data-muted={muted}>
          {established
            ? <span className="kv-voice-orb">{[0, 1, 2, 3, 4].map((filament) => <span key={filament} />)}</span>
            : <IconWaveform className="kv-icon" />}
        </span>
        <p key="label" role="status">{error ? t("chatVoiceStartupFailed") : status}{running && textOnly && ` · ${t("chatVoiceTextOnly")}`}</p>
      </header>
      {error && <p key="error" role="alert" className="kv-voice-panel-caption">{error}</p>}
      {state === "awaiting-microphone" && (
        <Button
          key="enable"
          type="button"
          size="sm"
          onClick={() => active.current?.enableMicrophone()}
        >
          {t("chatVoiceEnableMicrophone")}
        </Button>
      )}
      {state === "requesting" && (
        <p key="permission" className="kv-voice-panel-caption">{t("chatVoiceMicrophonePermissionHelp")}</p>
      )}
      {state === "playback-blocked" && (
        <Button key="play" type="button" size="sm" variant="outline" onClick={play}>
          {t("chatVoicePlay")}
        </Button>
      )}
      {established && (
        <p key="caption" className="kv-voice-panel-caption kv-voice-caption-slot" dir="auto" ref={captionSlot}>
          {visibleCaption?.text.slice(0, visibleCaption.newTextAt)}
          {visibleCaption && visibleCaption.newTextAt < visibleCaption.text.length && (
            <span key={visibleCaption.text} className="kv-voice-caption-new">
              {visibleCaption.text.slice(visibleCaption.newTextAt)}
            </span>
          )}
        </p>
      )}
      {error ? (
        <div key="error-controls" className="kv-voice-panel-controls">
          <Button key="retry" type="button" size="sm" disabled={cannotStart} onClick={toggle}>{t("chatVoiceRetry")}</Button>
          <Button key="dismiss" type="button" size="sm" variant="outline" onClick={() => setError("")}>{t("chatVoiceDismiss")}</Button>
        </div>
      ) : (
        <div key="controls" className="kv-voice-panel-controls">
          <Button
            key="mute"
            type="button"
            size="sm"
            variant="outline"
            title={muteLabel}
            aria-label={t("coordinatorVoiceMute")}
            aria-pressed={muted}
            data-testid="voice-plugin-mute"
            onClick={toggleMute}
          >
            <MuteIcon key="icon" className="kv-icon" />
            <span key="label">{t(muted ? "chatVoiceUnmuteShort" : "chatVoiceMuteShort")}</span>
          </Button>
          {!showActiveLabel && <Button key="end" type="button" size="sm" variant="outline" aria-label={t("chatVoiceStop")} onClick={stop}>
            <IconPlayerStopFilled key="icon" className="kv-icon kv-icon--stop" />
            <span key="label">{t("chatVoiceEndShort")}</span>
          </Button>}
        </div>
      )}
    </section>
  );

  if (Popover && PopoverAnchor && PopoverContent) {
    const preventDefault = (event: Event) => event.preventDefault();
    return (
      <Popover open={Boolean(panel)} modal={false}>
        <PopoverAnchor key="anchor" asChild>{launcher}</PopoverAnchor>
        <PopoverContent
          key="panel"
          aria-label={t("chatVoicePanel")}
          className="kv-voice-popover"
          side="top"
          align="end"
          sideOffset={8}
          onOpenAutoFocus={preventDefault}
          onCloseAutoFocus={preventDefault}
          onInteractOutside={preventDefault}
        >
          {panel}
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <div className="kv-voice-anchor">
      <div key="control">{launcher}</div>
      {panel && <div key="panel" className="kv-voice-panel-inline">{panel}</div>}
    </div>
  );
}
