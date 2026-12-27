import { useProvider } from "./provider";
import { useLayoutEffect, useRef } from "react";
import { CoordinatorVoiceAction } from "./coordinator-action";
import { host, type NativeVoiceActions, type PluginConversationVoiceActivity, type PluginComposerSlotProps, type PluginHostApi } from "./host";
import { DRAFT_MODEL, type VoiceSettings } from "./settings";
import { stockConversationVoice } from "./stock-conversation";

type Props = {
  composer: PluginComposerSlotProps["composer"];
  taskId: string;
  sessionId: string;
  followTasks: boolean;
  disabled: boolean;
  touch: boolean;
  settings: VoiceSettings;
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
      draft={props.settings.draftBeforeSending ? props.composer : undefined}
      model={props.settings.realtimeModel}
    />
  );
}

function ObservedVoice(props: Props & {
  history: NonNullable<PluginHostApi["conversation"]>;
  actions: NativeVoiceActions;
}) {
  const { history, sessionId, taskId } = props;
  const turns = history.useSessionTurns(sessionId, taskId);
  const messages = history.useSessionMessages({ sessionId, taskId, authorTypes: ["agent"], sort: "desc", pageSize: 20 });
  const active = turns.turns.filter((turn) => !turn.completedAt);
  const activeId = active.length === 1 ? active[0]?.id : undefined;
  const latest = activeId && messages.messages.find((message) =>
    message.turnId === activeId && (message.type === "message" || message.type === "content"),
  );
  const snapshot: PluginConversationVoiceActivity | undefined = turns.hydrated && !turns.error && !turns.removed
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
}: {
  composer: PluginComposerSlotProps;
  settings: VoiceSettings;
}) {
  const { taskId, activeSessionId, surface, presentation, disabled } = composer;
  const pluginHost = host();
  const invoke = pluginHost.api.invokeAction;
  const eligible = !!invoke && !!taskId && !!activeSessionId && (surface === "task-chat" || surface === "quick-chat");
  const provider = useProvider(settings.draftBeforeSending ? DRAFT_MODEL : settings.realtimeModel, eligible);
  if (!eligible || provider.status !== "ready") return null;
  const props = { composer: composer.composer, followTasks: surface === "task-chat", taskId, sessionId: activeSessionId, disabled, touch: presentation === "mobile", settings };
  const actions = stockConversationVoice(
    invoke.bind(pluginHost.api), taskId, activeSessionId, composer.composer.interrupt?.bind(composer.composer),
  );
  const history = pluginHost.conversation;
  return typeof history?.useSessionTurns === "function" && typeof history.useSessionMessages === "function"
    ? <ObservedVoice {...props} actions={actions} history={history} />
    : renderVoice(props, actions);
}
