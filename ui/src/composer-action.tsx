/**
 * The microphone button kandev renders in every composer toolbar. One
 * component serves all four surfaces (task chat, Quick Chat, task creation,
 * new-session creation); only the slot name differs.
 *
 * Styling comes from this plugin's own ui/plugin.css rather than kandev's
 * Tailwind utilities, which are not compiled for code outside kandev's source
 * tree. See the header comment in that file.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { IconLoader, IconMicrophone, IconPlayerStopFilled, IconWaveform, IconWriting } from "./icons";
import { host, type PluginComposerSlotProps } from "./host";
import { registerAction, followAction, parkOwner, stopFollowing, type RegisteredAction } from "./active-action";
import { VoiceCosts } from "./costs";
import { parseCommand } from "./commands";
import { editDraft, forgetEdits, insertSpoken } from "./draft-editor";
import { deliverLate, registerComposer } from "./held-text";
import { DictationController } from "./dictation";
import { ChatVoiceAction } from "./chat-voice-action";
import { DRAFT_MODEL, type VoiceMode, type VoiceSettings } from "./settings";
import { useProvider } from "./provider";
import { activeVoiceSession, subscribeVoiceSession } from "./voice-session";
import { buildHoldHandlers, safePointerRelease } from "./hold-pointer";
import { microphoneSound } from "./sounds";
import type { PluginActionProps } from "@kdlbs/plugin-sdk";
import { useDictation, useIsCoarsePointer, useVoiceSettings } from "./use-dictation";
import { whisperModelConfig } from "./models";
import { t, type StringKey } from "./strings";
import type { DictationState, ModelLoadState } from "./dictation";
import type { VoiceError } from "./errors";

const TOOLTIP_KEY_BY_STATE: Record<DictationState, StringKey> = {
  idle: "tooltipIdle",
  requesting: "tooltipRequesting",
  recording: "tooltipRecording",
  processing: "tooltipProcessing",
};

const LABEL_KEY_BY_STATE: Record<DictationState, StringKey> = {
  idle: "actionLabelIdle",
  requesting: "actionLabelRequesting",
  recording: "actionLabelRecording",
  processing: "actionLabelProcessing",
};

type Component = React.ComponentType<Record<string, unknown>>;

type UiExports = {
  Action?: React.ComponentType<PluginActionProps>;
  Button: Component;
  Tooltip: Component;
  TooltipTrigger: Component;
  TooltipContent: Component;
  Progress: Component;
};

function ui(): UiExports {
  return host().ui as unknown as UiExports;
}

function classes(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

function percent(progress: number): number {
  if (!Number.isFinite(progress)) return 0;
  return Math.min(100, Math.max(0, Math.round(progress * 100)));
}

function ButtonIcon({
  state,
  modelLoad,
  showLoader = true,
}: {
  state: DictationState;
  modelLoad: ModelLoadState;
  showLoader?: boolean;
}) {
  if (showLoader && (state === "processing" || state === "requesting" || modelLoad.state === "loading")) {
    return <IconLoader className="kv-icon kv-spin" />;
  }
  if (state === "recording") return <IconPlayerStopFilled className="kv-icon kv-icon--stop" />;
  return <IconMicrophone className="kv-icon" />;
}

function ActionIcon({
  state,
  modelLoad,
  recording,
}: {
  state: DictationState;
  modelLoad: ModelLoadState;
  recording: boolean;
}) {
  return (
    <span className="kv-action-icon">
      <ButtonIcon key="voice-icon" state={state} modelLoad={modelLoad} showLoader={false} />
      {recording && <span key="recording-pulse" aria-hidden className="kv-pulse-ring" />}
    </span>
  );
}

/**
 * Hold is unreliable on touch even with pointer capture: the platform reclaims
 * the pointer for system gestures, and the stored preference becomes a trap.
 * Coarse-pointer devices silently get toggle; the saved preference is left
 * alone so docking a keyboard restores the user's choice without a save.
 */
export function resolveEffectiveMode(prefMode: "hold" | "toggle", coarse: boolean): "hold" | "toggle" {
  return prefMode === "hold" && !coarse ? "hold" : "toggle";
}

export function unsupportedReasonKey(): StringKey {
  if (typeof window === "undefined") return "unavailableHere";
  if (!window.isSecureContext) return "unavailableInsecure";
  return "unavailableBrowser";
}

/**
 * Rendered instead of a working button when no engine is available. It stays
 * visible and tappable on purpose: hiding it left mobile users with no way to
 * discover that dictation needs a secure context.
 */
function UnsupportedAction({
  disabled,
  buttonRef,
  recordingMode,
}: {
  disabled: boolean;
  recordingMode: "device" | "cloud";
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const { Action, Button, Tooltip, TooltipTrigger, TooltipContent } = ui();
  const cloud = recordingMode === "cloud";
  const label = t(cloud ? "modeCloudUnavailable" : "unavailableTitle");
  const Icon = cloud ? IconWriting : IconMicrophone;
  const testId = cloud ? "voice-plugin-cloud-recorded" : "voice-plugin-button";
  const onClick = () =>
    host().toast.error(label, {
      description: t(cloud && window.isSecureContext ? "modeCloudUnavailableHelp" : unsupportedReasonKey()),
    });
  if (typeof Action === "function") {
    return (
      <Action
        ref={buttonRef}
        label={label}
        icon={<Icon className="kv-icon" />}
        tooltip={t("unavailableTapForDetails")}
        disabled={disabled}
        data-testid={testId}
        data-state="unsupported"
        onClick={onClick}
      />
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger key="unavailable-trigger" asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          ref={buttonRef}
          aria-label={label}
          data-testid={testId}
          data-state="unsupported"
          disabled={disabled}
          onClick={onClick}
          className="kv-btn kv-btn--unsupported"
        >
          <Icon className="kv-icon" />
        </Button>
      </TooltipTrigger>
      <TooltipContent key="unavailable-tooltip">{t("unavailableTapForDetails")}</TooltipContent>
    </Tooltip>
  );
}

function ModelLoadIndicator({ modelLoad, modelLabel }: { modelLoad: ModelLoadState; modelLabel: string }) {
  const { Progress } = ui();
  if (modelLoad.state !== "loading") return null;
  const pct = percent(modelLoad.progress);
  return (
    <div
      className="kv-model-load"
      data-testid="voice-plugin-model-load"
      aria-label={t("modelDownloading", { modelLabel })}
    >
      <Progress value={pct} className="kv-model-load__bar" />
      <span className="kv-model-load__pct">{`${pct}%`}</span>
    </div>
  );
}

export function VoiceComposerAction({ slotProps }: { slotProps?: unknown }) {
  const props = slotProps as PluginComposerSlotProps | undefined;
  const settings = useVoiceSettings();
  // Turning Voice Mode off must cost nothing, including the capability probes
  // and the microphone permission prompt, so the real work lives in a child.
  // Older hosts may still render chat-input-actions while forwarding only task
  // and session ids. A microphone control cannot safely target a composer
  // without the host capability, so fail closed instead of recording audio
  // that cannot be inserted or throwing when its transcript arrives.
  if (!settings.enabled || !hasComposerSlotContract(props)) return null;
  return <VoiceToolbar composer={props} settings={settings} />;
}

function hasComposerSlotContract(
  value: PluginComposerSlotProps | undefined,
): value is PluginComposerSlotProps {
  if (!value) return false;
  return (
    (value.surface === "task-chat" ||
      value.surface === "quick-chat" ||
      value.surface === "task-create" ||
      value.surface === "new-session") &&
    typeof value.composer?.insertText === "function" &&
    typeof value.composer?.submit === "function"
  );
}

const MODE_LABEL: Record<VoiceMode, StringKey> = {
  device: "modeDevice",
  cloud: "modeCloud",
  agent: "modeAgent",
};
const MODE_ICON = { device: IconMicrophone, cloud: IconWriting, agent: IconWaveform };

let lastMode: VoiceMode = "device";

function VoiceToolbar({
  composer,
  settings,
}: {
  composer: PluginComposerSlotProps;
  settings: VoiceSettings;
}) {
  const [picked, setPicked] = useState(lastMode);
  const [active, setActive] = useState<VoiceMode | undefined>();
  const setRunning = useCallback((mode: VoiceMode, running: boolean) => {
    setActive((current) => (running ? mode : current === mode ? undefined : current));
  }, []);
  const deviceRunning = useCallback((running: boolean) => setRunning("device", running), [setRunning]);
  const cloudRunning = useCallback((running: boolean) => setRunning("cloud", running), [setRunning]);
  const agentRunning = useCallback((running: boolean) => setRunning("agent", running), [setRunning]);
  const canCall =
    !!host().api.invokeAction &&
    !!composer.taskId &&
    !!composer.activeSessionId &&
    (composer.surface === "task-chat" || composer.surface === "quick-chat");
  const liveCloud = settings.cloudEngine === "live";
  const cloud = useProvider(DRAFT_MODEL, canCall && settings.cloudEnabled && liveCloud);
  const agent = useProvider(settings.realtimeModel, canCall && settings.agentEnabled);
  const liveSession = useSyncExternalStore(subscribeVoiceSession, activeVoiceSession);
  const available: VoiceMode[] = [];
  if (settings.deviceEnabled && settings.showDictationButton) available.push("device");
  if (settings.cloudEnabled && (!liveCloud || cloud.status === "ready")) available.push("cloud");
  if (settings.agentEnabled && agent.status === "ready") available.push("agent");
  const selected = available.includes(picked) ? picked : available[0];
  const combined = settings.toolbar === "combined";
  const isHidden = (mode: VoiceMode) => (active ? mode !== active : combined && mode !== selected);
  const { composer: capability, taskId, activeSessionId } = composer;
  useLayoutEffect(() => {
    if (taskId) return registerComposer({ taskId, sessionId: activeSessionId }, capability);
  }, [capability, taskId, activeSessionId]);
  const scope = `${composer.surface}:${composer.taskId}:${composer.activeSessionId}`;
  const recordingCloud = settings.cloudEnabled && !liveCloud;
  return (
    <div className="kv-action kv-toolbar" data-testid="voice-plugin-toolbar">
      {settings.deviceEnabled && (
        <div key="device" hidden={settings.showDictationButton && isHidden("device")}>
          <EnabledVoiceComposerAction
            key={scope}
            {...composer}
            recordingMode="device"
            showButton={settings.showDictationButton}
            followTasks={settings.deviceFollowsTasks}
            onRunningChange={deviceRunning}
            disabled={composer.disabled || !!liveSession || (!!active && active !== "device")}
          />
        </div>
      )}
      {recordingCloud && (
        <div key="cloud-recorded" hidden={isHidden("cloud")}>
          <EnabledVoiceComposerAction
            key={scope}
            {...composer}
            recordingMode="cloud"
            showButton
            followTasks={settings.cloudFollowsTasks}
            onRunningChange={cloudRunning}
            disabled={composer.disabled || !!liveSession || (!!active && active !== "cloud")}
          />
        </div>
      )}
      {liveCloud && available.includes("cloud") && (
        <div key="cloud-live" hidden={isHidden("cloud")}>
          <ChatVoiceAction
            key={`cloud:${scope}`}
            composer={composer}
            settings={settings}
            mode="cloud"
            blocked={!!active && active !== "cloud"}
            onRunningChange={cloudRunning}
          />
        </div>
      )}
      {available.includes("agent") && (
        <div key="agent" hidden={isHidden("agent")}>
          <ChatVoiceAction
            key={`agent:${scope}`}
            composer={composer}
            settings={settings}
            mode="agent"
            blocked={!!active && active !== "agent"}
            onRunningChange={agentRunning}
          />
        </div>
      )}
      {combined && !active && available.length > 1 && (
        <VoiceModePicker
          key="picker"
          available={available}
          selected={selected}
          onPick={(mode) => {
            lastMode = mode;
            setPicked(mode);
          }}
        />
      )}
    </div>
  );
}

function VoiceModePicker({
  available,
  selected,
  onPick,
}: {
  available: VoiceMode[];
  selected?: VoiceMode;
  onPick: (mode: VoiceMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const { Popover, PopoverTrigger, PopoverContent } = host().ui as {
    Popover?: Component;
    PopoverTrigger?: Component;
    PopoverContent?: Component;
  };
  if (!Popover || !PopoverTrigger || !PopoverContent) {
    return (
      <select
        className="kv-mode-select"
        aria-label={t("modeChoose")}
        value={selected}
        onChange={(event) => {
          const mode = available.find((mode) => mode === event.currentTarget.value);
          if (mode) onPick(mode);
        }}
      >
        {available.map((mode) => (
          <option key={mode} value={mode}>
            {t(MODE_LABEL[mode])}
          </option>
        ))}
      </select>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger key="trigger" asChild>
        <button
          type="button"
          className="kv-mode-trigger"
          aria-label={t("modeChoose")}
          title={t("modeChoose")}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor" strokeLinecap="round" />
          </svg>
        </button>
      </PopoverTrigger>
      <PopoverContent
        key="menu"
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={8}
        className="kv-mode-options"
        aria-label={t("modeChoose")}
      >
        <div role="group" aria-label={t("modeChoose")}>
          {available.map((mode) => {
            const Icon = MODE_ICON[mode];
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={mode === selected}
                onClick={() => {
                  onPick(mode);
                  setOpen(false);
                }}
              >
                <Icon className="kv-icon" />
                {t(MODE_LABEL[mode])}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

type DictationActionProps = PluginComposerSlotProps & {
  recordingMode: "device" | "cloud";
  showButton: boolean;
  followTasks: boolean;
  onRunningChange: (running: boolean) => void;
};

function EnabledVoiceComposerAction(props: DictationActionProps) {
  const { Action, Button, Tooltip, TooltipTrigger, TooltipContent } = ui();
  const settings = useVoiceSettings();
  const coarse = useIsCoarsePointer();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const activePointerId = useRef<number | null>(null);
  const runScope = `${props.surface}:${props.taskId ?? ""}:${props.activeSessionId ?? ""}`;
  const action = useRef<RegisteredAction | null>(null);
  const cloud = props.recordingMode === "cloud";
  const savedMode = cloud ? settings.cloudMode : settings.deviceMode;
  const autoSend = cloud ? settings.cloudAutoSend : settings.deviceAutoSend;
  const effectiveMode = resolveEffectiveMode(savedMode, coarse || props.presentation === "mobile");
  const continuous = effectiveMode === "toggle" && !autoSend;
  const follows = continuous && props.followTasks;
  const currentRunScope = useRef(runScope);
  const activeRunScope = useRef<string | null>(null);
  const releaseActivePointer = useCallback(() => {
    const pointerId = activePointerId.current;
    activePointerId.current = null;
    if (pointerId !== null && buttonRef.current) {
      safePointerRelease(buttonRef.current, pointerId);
    }
  }, []);

  // The capability object is stable for the composer's mount, but read it back
  // through a ref anyway: an insertion happens seconds after the button was
  // pressed, long after this render's props were captured, and kandev may
  // hand out a fresh object if the composer remounts in between.
  const composerRef = useRef(props.composer);
  const autoSendRef = useRef(autoSend);
  useLayoutEffect(() => {
    composerRef.current = props.composer;
    autoSendRef.current = autoSend;
    if (currentRunScope.current !== runScope) {
      currentRunScope.current = runScope;
      activeRunScope.current = null;
      releaseActivePointer();
    }
  }, [props.composer, autoSend, runScope, releaseActivePointer]);

  // Handlers registered once, or running after a render, read the latest here.
  const live = useRef({
    toggle: () => {}, startInCurrentScope: () => {}, cancelCurrentRun: () => {}, finish: () => {}, holdToTalk: false,
    running: false, park: (): DictationController | undefined => undefined,
  });
  const onTranscript = useCallback((text: string) => {
    const transcriptScope = activeRunScope.current;
    if (!transcriptScope || transcriptScope !== currentRunScope.current) return;

    const composer = composerRef.current;
    const command = parseCommand(text, composer);
    if (command === "stop") {
      live.current.finish();
      return;
    }
    if (command && command !== "send") {
      if (!editDraft(composer, command)) host().toast.error(t("errComposerGone"));
      return;
    }
    if (command === "send") {
      forgetEdits(composer);
      void composer.submit().then((result) => {
        if (result.status !== "submitted") host().toast.error(t("draftBlocked"));
      });
      return;
    }
    const inserted = insertSpoken(composer, text);
    if (inserted.status === "unavailable") {
      host().toast.error(t("errComposerGone"));
      return;
    }
    if (inserted.status === "ignored" || !autoSendRef.current) return;
    // Defer one frame so the composer's own onChange has flushed before the
    // native submit handler reads the draft back.
    requestAnimationFrame(() => {
      if (currentRunScope.current !== transcriptScope) return;
      void composer.submit();
    });
  }, []);

  const onError = useCallback((error: VoiceError) => {
    stopFollowing();
    // "No speech" is an ordinary outcome of a short press, not a failure.
    if (error.code === "no-speech") host().toast(error.message);
    else host().toast.error(error.message);
  }, []);

  const { composer: ownComposer, taskId, activeSessionId } = props;
  const onLate = useCallback((text: string) => {
    const command = parseCommand(text, ownComposer);
    if (command === "stop") return;
    if (command === "send") {
      void ownComposer.submit().then((result) => {
        if (result.status !== "submitted") host().toast.error(t("draftBlocked"));
      });
    } else if (command) editDraft(ownComposer, command);
    else if (insertSpoken(ownComposer, text).status === "unavailable") {
      deliverLate({ taskId, sessionId: activeSessionId }, text);
    }
  }, [ownComposer, taskId, activeSessionId]);
  // Runs before the recording below is cleaned up on unmount.
  useLayoutEffect(() => {
    currentRunScope.current = runScope;
    return () => {
      if (action.current) parkOwner(action.current);
      currentRunScope.current = "";
    };
  }, [runScope]);

  const costs = useMemo(
    () =>
      new VoiceCosts(
        {
          taskId: props.taskId ?? undefined,
          sessionId: props.activeSessionId ?? undefined,
        },
        props.surface === "task-create" && !props.taskId,
      ),
    [props.taskId, props.activeSessionId, props.surface],
  );
  const register = props.registerTaskCreatedHandler;
  useLayoutEffect(() => register?.((task) => costs.created(task.id)), [register, costs]);
  const { supported, snapshot, start, stop, cancel, park, adopt, leave } = useDictation({
    onLate,
    costs,
    recordingMode: props.recordingMode,
    continuous,
    onTranscript,
    onError,
    runScope,
  });
  const { state, modelLoad } = snapshot;
  const recording = state === "recording";
  useEffect(() => {
    if (!recording) return;
    microphoneSound(true);
    return () => microphoneSound(false);
  }, [recording]);
  const { onRunningChange } = props;
  const running = state !== "idle";
  useLayoutEffect(() => {
    onRunningChange(running);
    return () => onRunningChange(false);
  }, [running, onRunningChange]);

  const startInCurrentScope = useCallback(() => {
    activeRunScope.current = currentRunScope.current;
    start();
  }, [start]);
  const cancelCurrentRun = useCallback(() => {
    activeRunScope.current = null;
    releaseActivePointer();
    cancel();
  }, [cancel, releaseActivePointer]);

  // A composer that goes disabled mid-recording (the agent started, the form
  // is submitting) must not leave the microphone indicator burning.
  useEffect(() => {
    if (props.disabled && (state === "recording" || state === "requesting")) cancelCurrentRun();
  }, [props.disabled, state, cancelCurrentRun]);

  // Some task tabs keep their inactive composer mounted. Stop on deselection
  // even when a mode's handoff is disabled.
  useLayoutEffect(() => {
    if (follows || !running || props.surface !== "task-chat") return;
    const store = host().store;
    const changed = () => {
      const tasks = (store.getState() as { tasks?: { activeTaskId?: string; activeSessionId?: string } })
        .tasks;
      if (
        tasks?.activeTaskId &&
        (tasks.activeTaskId !== props.taskId ||
          (tasks.activeSessionId && tasks.activeSessionId !== props.activeSessionId)) &&
        !leave()
      )
        cancelCurrentRun();
    };
    changed();
    return store.subscribe(changed);
  }, [follows, running, props.surface, props.taskId, props.activeSessionId, cancelCurrentRun, leave]);

  const toggle = useCallback(() => {
    if (state === "idle") {
      if (follows && action.current) followAction(action.current);
      startInCurrentScope();
    } else if (state === "recording") {
      stopFollowing();
      stop();
    }
  }, [state, follows, startInCurrentScope, stop]);

  const usable = supported && !props.disabled;
  const finish = useCallback(() => {
    stopFollowing();
    stop();
  }, [stop]);
  const holdToTalk = effectiveMode === "hold";
  useLayoutEffect(() => {
    live.current = { toggle, startInCurrentScope, cancelCurrentRun, finish, holdToTalk, running, park };
  });
  useLayoutEffect(() => {
    const entry: RegisteredAction = {
      element: containerRef.current,
      surface: props.surface,
      taskId: props.taskId,
      sessionId: props.activeSessionId,
      usable: () => usable,
      toggle: () => live.current.toggle(),
      cancel: () => live.current.cancelCurrentRun(),
      holdToTalk: () => live.current.holdToTalk,
      press: () => live.current.startInCurrentScope(),
      release: (tap) => (tap ? live.current.cancelCurrentRun() : live.current.finish()),
      mode: props.recordingMode,
      running: () => live.current.running,
      park: follows ? () => live.current.park() : undefined,
      resume: follows ? (parked) => {
        if (!(parked instanceof DictationController)) return live.current.startInCurrentScope();
        activeRunScope.current = currentRunScope.current;
        adopt(parked);
      } : undefined,
    };
    action.current = entry;
    const unregister = registerAction(entry);
    return () => {
      activeRunScope.current = null;
      unregister();
    };
  }, [runScope, usable, follows, adopt, props.surface, props.recordingMode]);

  const modelLabel = whisperModelConfig(settings.whisperWebModel).label;
  const tooltip = useMemo(() => {
    if (modelLoad.state === "loading") {
      return t("tooltipDownloading", { modelLabel, pct: percent(modelLoad.progress) });
    }
    if (follows && state === "recording") return t("tooltipFollowing");
    const base = state === "idle" ? t(MODE_LABEL[props.recordingMode]) : t(TOOLTIP_KEY_BY_STATE[state]);
    return effectiveMode === "hold" && state === "idle" ? t("tooltipHold", { tooltip: base }) : base;
  }, [modelLoad, modelLabel, state, effectiveMode, follows, props.recordingMode]);

  // Keep the focus target mounted for the shortcut. Active recording and
  // processing controls remain visible until dictation returns to idle.
  if (!props.showButton && state === "idle") {
    return <div ref={containerRef} style={{ position: "absolute" }} />;
  }

  if (!supported) {
    return (
      <div
        ref={containerRef}
        className="kv-action"
        data-surface={props.surface}
        data-mode={savedMode}
        data-effective-mode={effectiveMode}
      >
        <UnsupportedAction
          recordingMode={props.recordingMode}
          disabled={props.disabled}
          buttonRef={buttonRef}
        />
      </div>
    );
  }

  const isBusy = state === "requesting" || state === "processing" || modelLoad.state === "loading";
  const pointerHandlers = holdToTalk ? buildHoldHandlers(startInCurrentScope, stop, activePointerId) : {};
  const activeText = running
    ? `${t(props.recordingMode === "cloud" ? "modeCloud" : "modeOnDevice")} · ${t(state === "recording" ? "modeRecording" : LABEL_KEY_BY_STATE[state])}`
    : undefined;
  const touch = coarse || props.presentation === "mobile";

  return (
    <div
      ref={containerRef}
      className="kv-action"
      data-surface={props.surface}
      data-mode={savedMode}
      data-effective-mode={effectiveMode}
      data-active={running}
      data-touch={touch}
    >
      <ModelLoadIndicator key="model-load" modelLoad={modelLoad} modelLabel={modelLabel} />
      {typeof Action === "function" ? (
        <Action
          key="voice-action"
          ref={buttonRef}
          label={t(
            state === "idle" && props.recordingMode === "cloud" ? "modeCloud" : LABEL_KEY_BY_STATE[state],
          )}
          icon={
            state === "idle" && props.recordingMode === "cloud" ? (
              <IconWriting className="kv-icon" />
            ) : (
              <ActionIcon state={state} modelLoad={modelLoad} recording={recording} />
            )
          }
          text={activeText}
          tone={recording ? "danger" : "neutral"}
          pressed={recording}
          disabled={props.disabled || (isBusy && !recording)}
          busy={isBusy}
          tooltip={tooltip}
          data-testid={
            props.recordingMode === "cloud" ? "voice-plugin-cloud-recorded" : "voice-plugin-button"
          }
          data-state={state}
          onClick={holdToTalk ? undefined : toggle}
          {...pointerHandlers}
        />
      ) : (
        <Tooltip key="legacy-voice-action">
          <TooltipTrigger key="legacy-trigger" asChild>
            <Button
              type="button"
              ref={buttonRef}
              variant="ghost"
              size="icon"
              aria-label={t(
                state === "idle" && props.recordingMode === "cloud" ? "modeCloud" : LABEL_KEY_BY_STATE[state],
              )}
              aria-pressed={recording}
              data-testid={
                props.recordingMode === "cloud" ? "voice-plugin-cloud-recorded" : "voice-plugin-button"
              }
              data-state={state}
              disabled={props.disabled || (isBusy && !recording)}
              onClick={holdToTalk ? undefined : toggle}
              {...pointerHandlers}
              className={classes("kv-btn", touch && "kv-btn--touch", recording && "kv-btn--recording")}
            >
              {activeText && (
                <span key="text" className="kv-active-label">
                  {activeText}
                </span>
              )}
              {running ? (
                <span key="active-icon" className="kv-active-icon">
                  <ButtonIcon state={state} modelLoad={modelLoad} />
                </span>
              ) : props.recordingMode === "cloud" ? (
                <IconWriting key="cloud-icon" className="kv-icon" />
              ) : (
                <ButtonIcon key="legacy-icon" state={state} modelLoad={modelLoad} />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent key="legacy-tooltip">{tooltip}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}
