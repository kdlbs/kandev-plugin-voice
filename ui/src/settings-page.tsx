/**
 * Settings > Plugins > Voice Mode. Personal transcription and voice preferences.
 *
 * The host supplies the settings rows and group frame, so the structure stays
 * readable even when `ui/plugin.css` fails to load. On hosts before the
 * personal settings slot, the same component renders through the legacy
 * `plugin-settings` slot with local structural styles.
 */
import { useEffect, useState } from "react";
import { CostHistory } from "./cost-history";
import { ModeCosts } from "./mode-costs";
import { IconChevron, IconMicrophone, IconWaveform, IconWriting } from "./icons";
import { VOICE_TOOLS } from "./voice-tools";
import { TestButton } from "./test-button";
import { useProvider } from "./provider";
import { host } from "./host";
import { DictationCheck } from "./dictation-check";
import { validSendPhrase } from "./commands";
import { relayModelRetiring } from "./engines/server-relay";
import { LanguagesField, PhraseField, Segmented, WordsField } from "./settings-fields";
import { useShortcutLabel } from "./shortcut-label";
import { SHORTCUTS } from "./shortcuts";
import { detectVoiceCapabilities, resolveActiveEngine } from "./capabilities";
import { CLOUD_LANGUAGE_OPTIONS, LANGUAGE_OPTIONS } from "./languages";
import { formatApproxSize, WHISPER_WEB_MODELS } from "./models";
import { t, type StringKey } from "./strings";
import {
  DRAFT_MODEL,
  type CallModel,
  LIVE_SPEEDS,
  REALTIME_MODELS,
  REALTIME_VOICES,
  updateSettings,
  type IdleTimeout,
  type KeepReady,
  type RealtimeModel,
  type RealtimeVoice,
  type VoiceEngine,
  type VoiceSettings,
  type VoiceMode,
  type VoiceActivationMode,
  type WhisperWebModelSize,
} from "./settings";
import type { PluginPersonalSettingsSlotProps, PluginShortcutLink } from "./host";
import { useServerRelayAvailable, useVoiceSettings } from "./use-dictation";

type UiComponent = React.ComponentType<Record<string, unknown>>;

type SettingsRowComponent = React.ComponentType<{
  label: React.ReactNode;
  description?: React.ReactNode;
  descriptionId?: string;
  control: React.ReactNode;
  controlId?: string;
  touchTarget?: "switch";
}>;

type UiExports = {
  SettingsRow?: SettingsRowComponent;
  Switch: UiComponent;
  Select: UiComponent;
  SelectContent: UiComponent;
  SelectItem: UiComponent;
  SelectTrigger: UiComponent;
  SelectValue: UiComponent;
  Alert: UiComponent;
  AlertDescription: UiComponent;
};

function ui(): UiExports {
  return host().ui as unknown as UiExports;
}

function useCoarsePointer(): boolean {
  const responsive = host().useResponsiveBreakpoint?.() as
    | { isMobile: boolean; isFinePointer?: boolean }
    | undefined;
  if (responsive) return responsive.isMobile || responsive.isFinePointer === false;
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(pointer: coarse)").matches;
}

function SettingsRowView({
  label,
  description,
  descriptionId,
  control,
  controlId,
  touchTarget,
  testId,
}: {
  label: string;
  description?: string;
  descriptionId?: string;
  control: React.ReactNode;
  controlId?: string;
  touchTarget?: "switch";
  testId?: string;
}) {
  const SettingsRow = ui().SettingsRow;
  if (SettingsRow) {
    return (
      <div data-testid={testId}>
        <SettingsRow
          label={label}
          description={description}
          descriptionId={descriptionId}
          control={control}
          controlId={controlId}
          touchTarget={touchTarget}
        />
      </div>
    );
  }
  return (
    <div
      className="kv-row"
      data-testid={testId}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.75rem",
        paddingBlock: "0.75rem",
        borderTop: "1px solid var(--border)",
      }}
    >
      <div className="kv-row__text" style={{ minWidth: 0 }}>
        <label className="kv-row__label" htmlFor={controlId} style={{ fontWeight: 500 }}>
          {label}
        </label>
        {description && (
          <p
            className="kv-help"
            id={descriptionId ?? (controlId ? `${controlId}-help` : undefined)}
            style={{ margin: "0.25rem 0 0", color: "var(--muted-foreground)" }}
          >
            {description}
          </p>
        )}
      </div>
      <div
        className={touchTarget === "switch" ? "kv-row__control kv-row__control--switch" : "kv-row__control"}
        style={
          touchTarget === "switch"
            ? { display: "flex", alignItems: "center", justifyContent: "flex-end", minHeight: "2.75rem" }
            : undefined
        }
      >
        {control}
      </div>
    </div>
  );
}

type SelectOption<T extends string> = { value: T; label: string; disabled?: boolean };

function SelectField<T extends string>({
  id,
  label,
  help,
  selected,
  options,
  onChange,
}: {
  id: string;
  label: string;
  help?: string;
  selected: T;
  options: ReadonlyArray<SelectOption<T>>;
  onChange(value: T): void;
}) {
  const { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } = ui();
  return (
    <SettingsRowView
      label={label}
      description={help}
      descriptionId={`${id}-help`}
      controlId={id}
      testId={`${id}-row`}
      control={
        <Select
          value={selected}
          onValueChange={(value: string) => {
            const option = options.find((item) => item.value === value);
            if (option && !option.disabled) onChange(option.value);
          }}
        >
          <SelectTrigger
            id={id}
            aria-describedby={help ? `${id}-help` : undefined}
            className="kv-settings-select kv-cursor-pointer"
            data-testid={id}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className="kv-cursor-pointer"
              >
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  );
}

function SwitchRow({
  id,
  label,
  help,
  checked,
  onChange,
  testId,
}: {
  id: string;
  label: string;
  help?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  testId: string;
}) {
  const { Switch } = ui();
  const control = (
    <Switch
      id={id}
      data-testid={testId}
      aria-describedby={help ? `${id}-help` : undefined}
      checked={checked}
      onCheckedChange={onChange}
      className="kv-cursor-pointer"
    />
  );
  return (
    <SettingsRowView
      label={label}
      description={help}
      descriptionId={`${id}-help`}
      controlId={id}
      touchTarget="switch"
      testId={`${testId}-row`}
      control={control}
    />
  );
}

type EngineOption = {
  value: VoiceEngine;
  labelKey: StringKey;
  helpKey: StringKey;
  available: boolean;
};

function engineOptions(): EngineOption[] {
  const caps = detectVoiceCapabilities();
  return [
    {
      value: "auto",
      labelKey: "settingsEngineAuto",
      helpKey: "settingsEngineAutoHelp",
      available: true,
    },
    {
      value: "webSpeech",
      labelKey: "settingsEngineWebSpeech",
      helpKey: "settingsEngineWebSpeechHelp",
      available: caps.webSpeech,
    },
    {
      value: "whisperWeb",
      labelKey: "settingsEngineWhisperWeb",
      helpKey: "settingsEngineWhisperWebHelp",
      available: caps.whisperWeb,
    },
  ];
}

const MODEL_LABELS: Record<RealtimeModel, StringKey> = {
  default: "settingsRealtimeModelDefault",
  "gpt-realtime-2.1-mini": "settingsRealtimeModelMini",
  "gpt-realtime-2.1": "settingsRealtimeModelFull",
};

type VoicePreferences = {
  settings: VoiceSettings;
  save: (patch: Partial<VoiceSettings>) => void;
};

const MODE_CARDS = {
  device: { icon: IconMicrophone, title: "modeDevice", help: "modeDeviceHelp" },
  cloud: { icon: IconWriting, title: "modeCloud", help: "modeCloudHelp" },
  agent: { icon: IconWaveform, title: "modeAgent", help: "modeAgentHelp" },
} as const;

function ModeCard({
  mode,
  enabled,
  onChange,
  children,
}: {
  mode: VoiceMode;
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  children: React.ReactNode;
}) {
  const { Switch } = ui();
  const { icon: Icon, title, help } = MODE_CARDS[mode];
  const [open, setOpen] = useState(false);
  const shortcut = useShortcutLabel(mode);
  const touch = useCoarsePointer();
  const titleId = `voice-mode-${mode}-title`;
  const fieldsId = `voice-mode-${mode}-fields`;
  const expanded = enabled && open;
  return (
    <section className="kv-mode-card" aria-labelledby={titleId} data-testid={`voice-plugin-mode-${mode}`}>
      <header className="kv-mode-heading">
        <span className="kv-mode-icon">
          <Icon className="kv-icon" />
        </span>
        <div>
          <h3 id={titleId} className="kv-mode-title">
            {t(title)}
          </h3>
          <p className="kv-help">{t(help)}</p>
        </div>
        <div className="kv-mode-controls">
          {enabled && !open && !touch && <kbd className="kv-key">{shortcut}</kbd>}
          <Switch
            aria-label={t("modeEnable", { mode: t(title) })}
            checked={enabled}
            onCheckedChange={(next: boolean) => {
              onChange(next);
              setOpen(next);
            }}
          />
          <button
            type="button"
            className="kv-disclosure"
            aria-expanded={expanded}
            aria-controls={fieldsId}
            aria-label={t("modeSettings", { mode: t(title) })}
            disabled={!enabled}
            onClick={() => setOpen(!open)}
          >
            <IconChevron className="kv-icon" />
          </button>
        </div>
      </header>
      {enabled && (
        <div id={fieldsId} className="kv-mode-fields" hidden={!open}>
          {children}
        </div>
      )}
    </section>
  );
}

function FieldGroup({ title, children }: { title: StringKey; children: React.ReactNode }) {
  return (
    <div className="kv-group" role="group" aria-label={t(title)}>
      <h4 className="kv-group-title">{t(title)}</h4>
      <div className="kv-rows">{children}</div>
    </div>
  );
}

type ShortcutLinks = Partial<Pick<PluginPersonalSettingsSlotProps, "shortcutLink" | "shortcutEditor">> | undefined;

/** How a mode is started. Phones have no shortcut and always tap to toggle. */
function StartingFields({
  mode,
  activation,
  onActivation,
  autoSend,
  onAutoSend,
  shortcuts,
}: {
  mode: VoiceMode;
  activation: VoiceActivationMode;
  onActivation: (mode: VoiceActivationMode) => void;
  autoSend?: boolean;
  onAutoSend?: (send: boolean) => void;
  shortcuts: ShortcutLinks;
}) {
  const touch = useCoarsePointer();
  const shortcut = useShortcutLabel(mode);
  const editor = shortcuts?.shortcutEditor?.(SHORTCUTS[mode].id);
  const link: PluginShortcutLink | null = shortcuts?.shortcutLink?.(SHORTCUTS[mode].id) ?? null;
  const holds = activation === "hold" && !touch;
  if (touch && !onAutoSend) return null;
  return (
    <FieldGroup title={touch ? "groupRecording" : "groupShortcut"}>
      {!touch && (
        <SettingsRowView
          label={t("settingsShortcutLabel")}
          testId={`voice-shortcut-${mode}-row`}
          control={
            editor ? <div className="kv-shortcut-editor" ref={editor.ref} data-testid={`voice-shortcut-${mode}-editor`} /> :
            <div className="kv-inline">
              <kbd className="kv-key">{shortcut}</kbd>
              {link ? (
                <a
                  className="kv-link"
                  href={link.href}
                  onClick={link.onClick}
                  aria-label={t("settingsShortcutChangeFor", { mode: t(MODE_CARDS[mode].title) })}
                  data-testid={`voice-shortcut-${mode}-link`}
                >
                  {t("settingsShortcutChange")}
                </a>
              ) : (
                <span className="kv-help">{t("settingsShortcutFallback")}</span>
              )}
            </div>
          }
        />
      )}
      {!touch && (
        <SettingsRowView
          label={t("settingsActivationLabel")}
          description={t(holds ? "settingsActivationHoldHelp" : "settingsActivationToggleHelp")}
          testId={`voice-activation-${mode}`}
          control={
            <Segmented
              label={t("settingsActivationLabel")}
              value={activation}
              options={[
                { value: "toggle", label: t("settingsActivationToggle") },
                { value: "hold", label: t("settingsActivationHold") },
              ]}
              onChange={onActivation}
            />
          }
        />
      )}
      {onAutoSend && (
        <SwitchRow
          id={`voice-auto-send-${mode}`}
          testId={`voice-auto-send-${mode}`}
          label={t(holds ? "settingsSendOnRelease" : "settingsSendOnStop")}
          help={t(holds ? "settingsSendOnReleaseHelp" : "settingsSendOnStopHelp")}
          checked={autoSend === true}
          onChange={onAutoSend}
        />
      )}
    </FieldGroup>
  );
}

function IdleTimeoutField({
  mode,
  selected,
  onChange,
}: {
  mode: VoiceMode;
  selected: IdleTimeout;
  onChange: (timeout: IdleTimeout) => void;
}) {
  return (
    <SelectField<IdleTimeout>
      id={`voice-idle-timeout-${mode}`}
      label={t("settingsIdleTimeout")}
      help={t("settingsIdleTimeoutHelp")}
      selected={selected}
      options={[
        { value: "45s", label: t("settingsIdle45s") },
        { value: "5m", label: t("settingsIdle5m") },
        { value: "30m", label: t("settingsIdle30m") },
        { value: "never", label: t("settingsIdleNever") },
      ]}
      onChange={onChange}
    />
  );
}

function FollowTasks({
  mode,
  enabled,
  onChange,
}: {
  mode: VoiceMode;
  enabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <SwitchRow
      id={`voice-follow-${mode}`}
      testId={`voice-follow-${mode}`}
      label={t("modeFollowTasks")}
      help={t("modeFollowHelp")}
      checked={enabled}
      onChange={onChange}
    />
  );
}

function DeviceSettings({ settings, save, shortcuts }: VoicePreferences & { shortcuts: ShortcutLinks }) {
  const caps = detectVoiceCapabilities();
  const engines = engineOptions();
  const engine = resolveActiveEngine(settings.engine, caps, false);
  const selected = engines.find((option) => option.value === settings.engine);
  const engineHelp = t(selected?.helpKey ?? "settingsEngineAutoHelp");
  const whisperAvailable = engine === "whisperWeb";
  const coarsePointer = useCoarsePointer();
  return (
    <ModeCard
      mode="device"
      enabled={settings.deviceEnabled}
      onChange={(deviceEnabled) => save({ deviceEnabled })}
    >
      <StartingFields
        mode="device"
        activation={settings.deviceMode}
        onActivation={(deviceMode) => save({ deviceMode })}
        autoSend={settings.deviceAutoSend}
        onAutoSend={(deviceAutoSend) => save({ deviceAutoSend })}
        shortcuts={shortcuts}
      />
      <FieldGroup title="groupTranscription">
        <SelectField<VoiceEngine>
          id="voice-plugin-engine"
          label={t("settingsEngineLabel")}
          help={engineHelp}
          selected={settings.engine}
          options={engines.map((engine) => ({
            value: engine.value,
            disabled: !engine.available,
            label: t(engine.labelKey) + (engine.available ? "" : ` (${t("settingsEngineUnavailable")})`),
          }))}
          onChange={(engine) => save({ engine })}
        />
        {whisperAvailable && (
          <SelectField<WhisperWebModelSize>
            id="voice-plugin-model"
            label={t("settingsModelLabel")}
            help={t("settingsModelHelp")}
            selected={settings.whisperWebModel}
            options={Object.values(WHISPER_WEB_MODELS).map((model) => ({
              value: model.size,
              label: t("settingsModelOption", {
                label: model.label,
                size: formatApproxSize(model.approxBytes),
              }),
            }))}
            onChange={(whisperWebModel) => save({ whisperWebModel })}
          />
        )}
        <SelectField
          id="voice-plugin-language"
          label={t("settingsLanguageLabel")}
          help={t("settingsLanguageHelp")}
          selected={settings.language}
          options={[{ value: "auto", label: t("settingsLanguageAuto") }, ...LANGUAGE_OPTIONS]}
          onChange={(language) => save({ language })}
        />
      </FieldGroup>
      <FieldGroup title="groupBehaviour">
        <SwitchRow
          id="voice-plugin-show-dictation-button"
          testId="voice-plugin-show-dictation-button"
          label={t("settingsShowDictationButton")}
          help={t("settingsShowDictationButtonHelp")}
          checked={settings.showDictationButton}
          onChange={(showDictationButton) => save({ showDictationButton })}
        />
        <FollowTasks
          mode="device"
          enabled={settings.deviceFollowsTasks}
          onChange={(deviceFollowsTasks) => save({ deviceFollowsTasks })}
        />
      </FieldGroup>
      {window.isSecureContext &&
        (engine ? (
          <DictationCheck
            key={[engine, settings.language, settings.whisperWebModel].join(":")}
            engine={engine}
            settings={settings}
            touch={coarsePointer}
          />
        ) : (
          <p className="kv-help" role="status">
            {t("settingsNoEngine")}
          </p>
        ))}
    </ModeCard>
  );
}

function ProviderTest({
  model,
  dirty,
  label = t("testConnection"),
}: {
  model: CallModel;
  dirty?: boolean;
  label?: string;
}) {
  const { status, hintsRejected, test } = useProvider(model);
  const touch = useCoarsePointer();
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 10,
        alignItems: "center",
        marginBlock: 12,
        fontSize: 13,
      }}
    >
      <TestButton
        touch={touch}
        onClick={test}
        disabled={dirty || status === "testing" || status === "missing-key"}
      >
        {label}
      </TestButton>
      <span role="status">
        {dirty
          ? t("settingsSaveBeforeTest")
          : {
              ready: t(model === DRAFT_MODEL ? "modeTranscriptionReady" : "providerReady"),
              "missing-key": t("providerMissing"),
              untested: t("providerUntested"),
              testing: t("providerTesting"),
              failed: t("providerFailed"),
            }[status]}
      </span>
      {hintsRejected && <p className="kv-help">{t("settingsHintsRejected")}</p>}
    </div>
  );
}

type InstallationForm = PluginPersonalSettingsSlotProps["installationForm"];

function OpenAISetup({ form }: { form: InstallationForm }) {
  return (
    <div style={{ display: "grid", gap: 12, paddingBlock: 12, fontSize: 13, lineHeight: 1.55 }}>
      <div data-testid="voice-plugin-realtime-provider">
        <a
          href="https://platform.openai.com/api-keys"
          target="_blank"
          rel="noopener noreferrer"
          style={{ textDecoration: "underline", textUnderlineOffset: 3, fontWeight: 500 }}
        >
          {t("settingsGetKey")}
        </a>
        <p style={{ marginTop: 4 }}>{t(form ? "settingsKeySteps" : "settingsKeyLegacy")}</p>
        <p style={{ marginTop: 4, color: "var(--muted-foreground)" }}>{t("settingsKeyScope")}</p>
      </div>
      {form && <div ref={form.ref} data-testid="voice-installation-form" />}
    </div>
  );
}

function CloudRecordingCheck({ settings }: { settings: VoiceSettings }) {
  const available = useServerRelayAvailable();
  const touch = useCoarsePointer();
  if (!window.isSecureContext) return null;
  if (available === true && detectVoiceCapabilities().audioCapture) {
    return (
      <DictationCheck key={settings.language} engine="whisperServer" settings={settings} touch={touch} compact />
    );
  }
  return (
    <p className="kv-help" role="status">
      {t(available === null ? "testProbing" : available ? "testUnavailable" : "settingsRelayUnconfigured")}
    </p>
  );
}

function CloudSettings({
  settings,
  save,
  form,
  shortcuts,
}: VoicePreferences & { form: InstallationForm; shortcuts: ShortcutLinks }) {
  const live = settings.cloudEngine === "live";
  const touch = useCoarsePointer();
  // Resolves the probe that also reports a retiring model.
  useServerRelayAvailable(settings.cloudEnabled && !live);
  return (
    <ModeCard mode="cloud" enabled={settings.cloudEnabled} onChange={(cloudEnabled) => save({ cloudEnabled })}>
      <StartingFields
        mode="cloud"
        activation={settings.cloudMode}
        onActivation={(cloudMode) => save({ cloudMode })}
        autoSend={settings.cloudAutoSend}
        onAutoSend={(cloudAutoSend) => save({ cloudAutoSend })}
        shortcuts={shortcuts}
      />
      <FieldGroup title="groupTranscription">
        <SettingsRowView
          label={t("modeCloudEngine")}
          description={t(live ? "modeCloudLiveHelp" : "modeCloudRecordedHelp")}
          descriptionId="voice-cloud-mode-help"
          control={
            <Segmented
              label={t("modeCloudEngine")}
              describedBy="voice-cloud-mode-help"
              value={settings.cloudEngine}
              options={[
                { value: "live", label: t("modeCloudLive") },
                { value: "recorded", label: t("modeCloudRecorded") },
              ]}
              onChange={(cloudEngine) => save({ cloudEngine })}
            />
          }
        />
        <SettingsRowView
          label={t("settingsLanguagesLabel")}
          description={t("settingsLanguagesHelp")}
          descriptionId="voice-cloud-languages-help"
          controlId="voice-cloud-languages"
          control={
            <LanguagesField
              id="voice-cloud-languages"
              selected={settings.cloudLanguages}
              options={CLOUD_LANGUAGE_OPTIONS}
              onChange={(cloudLanguages) => save({ cloudLanguages })}
            />
          }
        />
        {live && (
          <SettingsRowView
            label={t("settingsLiveSpeed")}
            description={t("settingsLiveSpeedHelp")}
            control={
              <Segmented
                label={t("settingsLiveSpeed")}
                value={settings.liveSpeed}
                options={LIVE_SPEEDS.map((value) => ({ value, label: t(LIVE_SPEED_LABELS[value]) }))}
                onChange={(liveSpeed) => save({ liveSpeed })}
              />
            }
          />
        )}
      </FieldGroup>
      <FieldGroup title="groupBehaviour">
        {live && (
          <SwitchRow
            id="voice-stay-connected"
            testId="voice-stay-connected"
            label={t("settingsKeepReady")}
            help={t("settingsKeepReadyHelp")}
            checked={settings.cloudStayConnected}
            onChange={(cloudStayConnected) => save({ cloudStayConnected })}
          />
        )}
        {live && settings.cloudStayConnected && (
          <SelectField<KeepReady>
            id="voice-keep-ready"
            label={t("settingsKeepReadyFor")}
            selected={settings.cloudKeepReady}
            options={[
              { value: "1m", label: t("settingsKeepReady1m") },
              { value: "5m", label: t("settingsKeepReady5m") },
              { value: "10m", label: t("settingsKeepReady10m") },
              { value: "30m", label: t("settingsKeepReady30m") },
            ]}
            onChange={(cloudKeepReady) => save({ cloudKeepReady })}
          />
        )}
        {live && (touch || settings.cloudMode === "toggle") && (
          <IdleTimeoutField
            mode="cloud"
            selected={settings.cloudIdleTimeout}
            onChange={(cloudIdleTimeout) => save({ cloudIdleTimeout })}
          />
        )}
        <FollowTasks
          mode="cloud"
          enabled={settings.cloudFollowsTasks}
          onChange={(cloudFollowsTasks) => save({ cloudFollowsTasks })}
        />
      </FieldGroup>
      {live ? (
        <ProviderTest
          key={form?.savedRevision}
          model={DRAFT_MODEL}
          dirty={form?.dirty}
          label={t("modeTestTranscription")}
        />
      ) : (
        <>
          <CloudRecordingCheck key={form?.savedRevision} settings={settings} />
          {relayModelRetiring() && (
            <p className="kv-mode-note" role="note">
              {t("settingsModelRetiring")}
            </p>
          )}
        </>
      )}
      <ModeCosts mode="cloud" />
    </ModeCard>
  );
}

const LIVE_SPEED_LABELS = {
  faster: "settingsLiveFaster",
  balanced: "settingsLiveBalanced",
  accurate: "settingsLiveAccurate",
} as const;

function AgentSettings({
  form,
  settings,
  save,
  shortcuts,
}: VoicePreferences & { form: InstallationForm; shortcuts: ShortcutLinks }) {
  return (
    <ModeCard mode="agent" enabled={settings.agentEnabled} onChange={(agentEnabled) => save({ agentEnabled })}>
      <StartingFields
        mode="agent"
        activation={settings.agentMode}
        onActivation={(agentMode) => save({ agentMode })}
        shortcuts={shortcuts}
      />
      <FieldGroup title="groupConversation">
        <SelectField<RealtimeModel>
          id="voice-plugin-realtime-model"
          label={t("settingsRealtimeModelLabel")}
          help={t("settingsRealtimeModelHelp")}
          selected={settings.realtimeModel}
          options={REALTIME_MODELS.map((value) => ({ value, label: t(MODEL_LABELS[value]) }))}
          onChange={(realtimeModel) => save({ realtimeModel })}
        />
        <SwitchRow
          id="voice-plugin-spoken-replies"
          testId="voice-plugin-spoken-replies"
          label={t("settingsSpokenReplies")}
          help={t("settingsSpokenRepliesHelp")}
          checked={settings.spokenReplies}
          onChange={(spokenReplies) => save({ spokenReplies })}
        />
        {settings.spokenReplies && (
          <SelectField<RealtimeVoice>
            id="voice-plugin-coordinator-voice"
            label={t("settingsCoordinatorVoiceLabel")}
            help={t("settingsCoordinatorVoiceHelp")}
            selected={settings.coordinatorVoice}
            options={REALTIME_VOICES.map((value) => ({
              value,
              label: value.charAt(0).toUpperCase() + value.slice(1),
            }))}
            onChange={(coordinatorVoice) => save({ coordinatorVoice })}
          />
        )}
      </FieldGroup>
      <FieldGroup title="groupBehaviour">
        <IdleTimeoutField
          mode="agent"
          selected={settings.agentIdleTimeout}
          onChange={(agentIdleTimeout) => save({ agentIdleTimeout })}
        />
        <FollowTasks
          mode="agent"
          enabled={settings.agentFollowsTasks}
          onChange={(agentFollowsTasks) => save({ agentFollowsTasks })}
        />
      </FieldGroup>
      <ProviderTest
        key={settings.realtimeModel + ":" + (form?.savedRevision ?? 0)}
        model={settings.realtimeModel}
        dirty={form?.dirty}
      />
      <ModeCosts mode="agent" />
      <details className="kv-card-fold">
        <summary>{t("modeAvailableTools")}</summary>
        <p className="kv-help">{t("modeToolsHelp")}</p>
        <dl className="kv-tool-list">
          {VOICE_TOOLS.map((tool) => (
            <div key={tool.id}>
              <dt>
                {t(tool.label)} <code>{tool.id}</code>
              </dt>
              <dd>{t(tool.help)}</dd>
            </div>
          ))}
        </dl>
      </details>
    </ModeCard>
  );
}

function PageSection({ title, card = true, children }: { title: StringKey; card?: boolean; children: React.ReactNode }) {
  return (
    <section className="kv-section" aria-label={t(title)}>
      <h2 className="kv-section-title">{t(title)}</h2>
      {card ? <div className="kv-mode-card kv-rows">{children}</div> : children}
    </section>
  );
}

function WordsAndCommands({ settings, save, editing }: VoicePreferences & { editing: boolean }) {
  return (
    <PageSection title="sectionWords">
      <SettingsRowView
        label={t("settingsVocabulary")}
        description={t("settingsVocabularyHelp")}
        descriptionId="voice-vocabulary-help"
        controlId="voice-vocabulary"
        control={
          <WordsField
            id="voice-vocabulary"
            words={settings.vocabulary}
            onChange={(vocabulary) => save({ vocabulary })}
          />
        }
      />
      <SettingsRowView
        label={t("settingsSendPhrase")}
        description={t("settingsSendPhraseHelp")}
        descriptionId="voice-send-phrase-help"
        controlId="voice-send-phrase"
        control={
          <PhraseField
            id="voice-send-phrase"
            value={settings.sendPhrase}
            placeholder={t("settingsSendPhrasePlaceholder")}
            validate={(phrase) => (validSendPhrase(phrase) ? undefined : t("settingsSendPhraseShort"))}
            onChange={(sendPhrase) => save({ sendPhrase })}
          />
        }
      />
      <SwitchRow
        id="voice-commands"
        testId="voice-commands"
        label={t("settingsVoiceCommands")}
        help={t(editing ? "settingsVoiceCommandsMoreHelp" : "settingsVoiceCommandsHelp")}
        checked={settings.voiceCommands}
        onChange={(voiceCommands) => save({ voiceCommands })}
      />
    </PageSection>
  );
}

export type VoiceSettingsPageProps = {
  slotProps?: PluginPersonalSettingsSlotProps;
};

export function VoiceSettingsPage(props?: VoiceSettingsPageProps) {
  const slotProps = props?.slotProps;
  const { Alert, AlertDescription } = ui();
  const settings = useVoiceSettings();
  const [showHistory, setShowHistory] = useState(false);
  const [secureContext, setSecureContext] = useState(true);

  useEffect(() => {
    setSecureContext(typeof window === "undefined" ? true : window.isSecureContext);
  }, []);

  const save = (patch: Parameters<typeof updateSettings>[0]) => {
    void updateSettings(patch).catch(() => host().toast.error(t("settingsSaveFailed")));
  };

  return (
    <div
      className="kv-settings"
      data-testid="voice-plugin-settings"
      style={{ display: "flex", flexDirection: "column", gap: "1rem" }}
    >
      {!secureContext && (
        <Alert variant="destructive">
          <AlertDescription>{t("settingsInsecureContext")}</AlertDescription>
        </Alert>
      )}

      <PageSection title="sectionGeneral">
        <SwitchRow
          id="voice-plugin-enabled"
          testId="voice-plugin-enabled"
          label={t("settingsEnabledLabel")}
          help={t("settingsEnabledHelp")}
          checked={settings.enabled}
          onChange={(enabled) => save({ enabled })}
        />
        {settings.enabled && (
          <SettingsRowView
            label={t("modeToolbar")}
            control={
              <Segmented
                label={t("modeToolbar")}
                value={settings.toolbar}
                options={[
                  { value: "separate", label: t("modeSeparate") },
                  { value: "combined", label: t("modeCombined") },
                ]}
                onChange={(toolbar) => save({ toolbar })}
              />
            }
          />
        )}
        {settings.enabled && (
          <SwitchRow
            id="voice-sounds"
            testId="voice-sounds"
            label={t("settingsSounds")}
            help={t("settingsSoundsHelp")}
            checked={settings.sounds}
            onChange={(sounds) => save({ sounds })}
          />
        )}
      </PageSection>

      {settings.enabled && (
        <>
          <PageSection title="sectionModes" card={false}>
            <DeviceSettings settings={settings} save={save} shortcuts={slotProps} />
            <CloudSettings
              settings={settings}
              save={save}
              form={slotProps?.installationForm}
              shortcuts={slotProps}
            />
            <AgentSettings
              settings={settings}
              save={save}
              form={slotProps?.installationForm}
              shortcuts={slotProps}
            />
          </PageSection>
          <WordsAndCommands
            settings={settings}
            save={save}
            // Hosts that place shortcuts here also let a plugin edit the draft.
            editing={!!slotProps?.shortcutEditor}
          />
        </>
      )}

      <PageSection title="sectionOpenAI">
        {(slotProps?.isAdministrator ?? true) ? (
          <details className="kv-card-fold" data-testid="voice-openai-setup">
            <summary>{t("modeOpenAISetup")}</summary>
            <OpenAISetup form={slotProps?.installationForm} />
          </details>
        ) : (
          <p className="kv-help" data-testid="voice-plugin-realtime-provider">
            {t("settingsRealtimeGuidance")}
          </p>
        )}
        {host().api.supportsCostEstimates && (
          <details className="kv-card-fold" onToggle={(e) => setShowHistory(e.currentTarget.open)}>
            <summary>{t("usageTitle")}</summary>
            <SwitchRow
              id="voice-track-costs"
              testId="voice-track-costs"
              label={t("usageTrack")}
              help={t("usageTrackHelp")}
              checked={settings.trackCosts}
              onChange={(trackCosts) => save({ trackCosts })}
            />
            {showHistory && <CostHistory />}
          </details>
        )}
      </PageSection>
    </div>
  );
}
