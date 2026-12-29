import { useLayoutEffect, useRef } from "react";
import { CoordinatorVoiceAction } from "./coordinator-action";
import {
  host,
  type NativeVoiceActions,
  type PluginConversationVoiceActivity,
  type PluginComposerSlotProps,
  type PluginHostApi,
} from "./host";
import type { VoiceSettings } from "./settings";
import { stockConversationVoice } from "./stock-conversation";
import { useIsCoarsePointer } from "./use-dictation";

type Props = {
  composer: PluginComposerSlotProps["composer"];
  taskId: string;
  sessionId: string;
  followTasks: boolean;
  disabled: boolean;
  touch: boolean;
  settings: VoiceSettings;
  mode: "cloud" | "agent";
  onRunningChange?: (active: boolean) => void;
  surface: PluginComposerSlotProps["surface"];
};

function renderVoice(props: Props, actions: NativeVoiceActions) {
  return (
    <CoordinatorVoiceAction
      coordinator={actions}
      scope={{ taskId: props.taskId, sessionId: props.sessionId }}
      disabled={props.disabled}
      touch={props.touch}
      voice={props.settings.coordinatorVoice}
      spokenReplies={props.settings.spokenReplies}
      followTasks={props.followTasks}
      mode={props.mode}
      surface={props.surface}
      holdToTalk={
        !props.touch && (props.mode === "cloud" ? props.settings.cloudMode : props.settings.agentMode) === "hold"
      }
      sendWhenFinished={props.mode === "cloud" && props.settings.cloudAutoSend}
      showActiveLabel
      onRunningChange={props.onRunningChange}
      draft={props.mode === "cloud" ? props.composer : undefined}
      model={props.settings.realtimeModel}
    />
  );
}

function ObservedVoice(
  props: Props & {
    history: NonNullable<PluginHostApi["conversation"]>;
    actions: NativeVoiceActions;
  },
) {
  const { history, sessionId, taskId } = props;
  const turns = history.useSessionTurns(sessionId, taskId);
  const messages = history.useSessionMessages({
    sessionId,
    taskId,
    authorTypes: ["agent"],
    sort: "desc",
    pageSize: 20,
  });
  const active = turns.turns.filter((turn) => !turn.completedAt);
  const activeId = active.length === 1 ? active[0]?.id : undefined;
  const latest =
    activeId &&
    messages.messages.find(
      (message) => message.turnId === activeId && (message.type === "message" || message.type === "content"),
    );
  const snapshot: PluginConversationVoiceActivity | undefined =
    turns.hydrated && !turns.error && !turns.removed
      ? { state: active.length ? "working" : "idle", text: latest ? latest.content.slice(0, 600) : undefined }
      : undefined;
  const latestSnapshot = useRef(snapshot);
  useLayoutEffect(() => {
    latestSnapshot.current = snapshot;
  });
  // Stock history only resolves when the renderer owns a conversation scope.
  // An unhydrated result is not evidence that the selected session is idle.
  return renderVoice(props, {
    ...props.actions,
    getActivity: (signal) => latestSnapshot.current ?? props.actions.getActivity?.(signal),
  });
}

export function ChatVoiceAction({
  composer,
  settings,
  mode,
  blocked,
  onRunningChange,
}: {
  composer: PluginComposerSlotProps;
  settings: VoiceSettings;
  mode: "cloud" | "agent";
  onRunningChange?: (active: boolean) => void;
  blocked: boolean;
}) {
  const { taskId, activeSessionId, surface, presentation, disabled } = composer;
  const coarse = useIsCoarsePointer();
  const pluginHost = host();
  const invoke = pluginHost.api.invokeAction;
  if (!invoke || !taskId || !activeSessionId) return null;
  const followTasks =
    surface === "task-chat" && (mode === "cloud" ? settings.cloudFollowsTasks : settings.agentFollowsTasks);
  const props: Props = {
    composer: composer.composer,
    surface,
    followTasks,
    taskId,
    sessionId: activeSessionId,
    disabled: disabled || blocked,
    touch: coarse || presentation === "mobile",
    settings,
    mode,
    onRunningChange,
  };
  const actions = stockConversationVoice(
    invoke.bind(pluginHost.api),
    taskId,
    activeSessionId,
    composer.composer.interrupt?.bind(composer.composer),
  );
  const history = pluginHost.conversation;
  return typeof history?.useSessionTurns === "function" &&
    typeof history.useSessionMessages === "function" ? (
    <ObservedVoice {...props} actions={actions} history={history} />
  ) : (
    renderVoice(props, actions)
  );
}
