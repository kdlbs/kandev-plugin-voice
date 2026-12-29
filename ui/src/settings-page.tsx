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
import { IconInfo, IconMicrophone, IconWaveform, IconWriting } from "./icons";
import { VOICE_TOOLS } from "./voice-tools";
import { TestButton } from "./test-button";
import { useProvider } from "./provider";
import { host } from "./host";
import { DictationCheck } from "./dictation-check";
import { detectVoiceCapabilities, resolveActiveEngine } from "./capabilities";
import { LANGUAGE_OPTIONS } from "./languages";
import { formatApproxSize, WHISPER_WEB_MODELS } from "./models";
import { t, type StringKey } from "./strings";
import {
  DRAFT_MODEL,
  type CallModel,
  REALTIME_MODELS,
  REALTIME_VOICES,
  updateSettings,
  type IdleTimeout,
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
  compact,
}: {
  id: string;
  label: string;
  help?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  testId: string;
  compact?: boolean;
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
  if (compact)
    return (
      <div className="kv-compact-switch" data-testid={`${testId}-row`}>
        <div>
          <label htmlFor={id}>{label}</label>
          {help && (
            <p className="kv-help" id={`${id}-help`}>
              {help}
            </p>
          )}
        </div>
        {control}
      </div>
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
  const titleId = `voice-mode-${mode}-title`;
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
        <Switch
          aria-label={t("modeEnable", { mode: t(title) })}
          checked={enabled}
          onCheckedChange={onChange}
        />
      </header>
      {children && <div className="kv-mode-fields">{children}</div>}
    </section>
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
      compact
      id={`voice-follow-${mode}`}
      testId={`voice-follow-${mode}`}
      label={t("modeFollowTasks")}
      checked={enabled}
      onChange={onChange}
    />
  );
}

function DeviceSettings({ settings, save }: VoicePreferences) {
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
      {settings.deviceEnabled && (
        <>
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
          <FollowTasks
            mode="device"
            enabled={settings.deviceFollowsTasks}
            onChange={(deviceFollowsTasks) => save({ deviceFollowsTasks })}
          />
        </>
      )}
    </ModeCard>
  );
}

function RecordingPreferences({
  settings,
  save,
  shortcutLink,
}: VoicePreferences & { shortcutLink: PluginShortcutLink | null }) {
  const coarsePointer = useCoarsePointer();
  return (
    <details className="kv-advanced">
      <summary>{t("modeAdvanced")}</summary>
      <SelectField
        id="voice-plugin-language"
        label={t("settingsLanguageLabel")}
        help={t("settingsLanguageHelp")}
        selected={settings.language}
        options={[{ value: "auto", label: t("settingsLanguageAuto") }, ...LANGUAGE_OPTIONS]}
        onChange={(language) => save({ language })}
      />

      <SwitchRow
        id="voice-plugin-show-dictation-button"
        testId="voice-plugin-show-dictation-button"
        label={t("settingsShowDictationButton")}
        help={t("settingsShowDictationButtonHelp")}
        checked={settings.showDictationButton}
        onChange={(showDictationButton) => save({ showDictationButton })}
      />

      {coarsePointer ? (
        <SettingsRowView
          label={t("settingsActivationLabel")}
          description={t("settingsTouchModeHelp")}
          testId="voice-plugin-touch-mode"
          control={<span className="kv-settings-value">{t("settingsActivationToggle")}</span>}
        />
      ) : (
        <SelectField<VoiceActivationMode>
          id="voice-plugin-mode"
          label={t("settingsActivationLabel")}
          help={t("settingsActivationHelp")}
          selected={settings.mode}
          options={[
            { value: "toggle", label: t("settingsActivationToggle") },
            { value: "hold", label: t("settingsActivationHold") },
          ]}
          onChange={(mode) => save({ mode })}
        />
      )}

      <SwitchRow
        id="voice-plugin-auto-send"
        testId="voice-plugin-auto-send"
        label={t("settingsAutoSendLabel")}
        help={t("settingsAutoSendHelp")}
        checked={settings.autoSend}
        onChange={(autoSend) => save({ autoSend })}
      />

      <SettingsRowView
        label={t("settingsShortcutLabel")}
        description={t("settingsShortcutHelp")}
        testId="voice-plugin-shortcut-row"
        control={
          shortcutLink ? (
            <a
              className="kv-link"
              href={shortcutLink.href}
              onClick={shortcutLink.onClick}
              data-testid="voice-plugin-shortcut-link"
              style={{
                display: "inline-flex",
                alignItems: "center",
                minHeight: coarsePointer ? 44 : 28,
                paddingInline: "0.25rem",
              }}
            >
              {t("settingsShortcutAction")}
            </a>
          ) : (
            <span className="kv-help">{t("settingsShortcutFallback")}</span>
          )
        }
      />

      <SelectField<IdleTimeout>
        id="voice-plugin-idle-timeout"
        label={t("settingsIdleTimeout")}
        help={t("settingsIdleTimeoutHelp")}
        selected={settings.idleTimeout}
        options={[
          { value: "45s", label: t("settingsIdle45s") },
          { value: "5m", label: t("settingsIdle5m") },
          { value: "30m", label: t("settingsIdle30m") },
          { value: "never", label: t("settingsIdleNever") },
        ]}
        onChange={(idleTimeout) => save({ idleTimeout })}
      />
    </details>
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
  const { status, test } = useProvider(model);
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

function CloudSettings({ settings, save, form }: VoicePreferences & { form: InstallationForm }) {
  return (
    <ModeCard
      mode="cloud"
      enabled={settings.cloudEnabled}
      onChange={(cloudEnabled) => save({ cloudEnabled })}
    >
      {settings.cloudEnabled && (
        <>
          <div
            className="kv-toolbar-choice kv-cloud-choice"
            role="group"
            aria-label={t("modeCloudEngine")}
            aria-describedby="voice-cloud-mode-help"
          >
            {(["live", "recorded"] as const).map((cloudEngine) => (
              <button
                key={cloudEngine}
                type="button"
                aria-pressed={settings.cloudEngine === cloudEngine}
                onClick={() => {
                  if (settings.cloudEngine !== cloudEngine) save({ cloudEngine });
                }}
              >
                {t(cloudEngine === "live" ? "modeCloudLive" : "modeCloudRecorded")}
              </button>
            ))}
          </div>
          <p id="voice-cloud-mode-help" className="kv-cloud-mode-help kv-help">
            {t(settings.cloudEngine === "live" ? "modeCloudLiveHelp" : "modeCloudRecordedHelp")}
          </p>
          {settings.cloudEngine === "live" ? (
            <ProviderTest
              key={form?.savedRevision}
              model={DRAFT_MODEL}
              dirty={form?.dirty}
              label={t("modeTestTranscription")}
            />
          ) : (
            <CloudRecordingCheck key={form?.savedRevision} settings={settings} />
          )}
          <ModeCosts mode="cloud" />
          <FollowTasks
            mode="cloud"
            enabled={settings.cloudFollowsTasks}
            onChange={(cloudFollowsTasks) => save({ cloudFollowsTasks })}
          />
        </>
      )}
    </ModeCard>
  );
}

function SpokenReplies({ settings, save }: VoicePreferences) {
  const { Switch } = ui();
  const [showInfo, setShowInfo] = useState(false);
  return (
    <div className="kv-spoken-row">
      <label htmlFor="voice-plugin-spoken-replies">{t("settingsSpokenReplies")}</label>
      <span className="kv-spoken-info" data-open={showInfo}>
        <button
          type="button"
          className="kv-info-button"
          aria-label={t("modeSpokenInfo")}
          aria-describedby="voice-spoken-info"
          onClick={() => setShowInfo((open) => !open)}
          onBlur={() => setShowInfo(false)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setShowInfo(false);
          }}
        >
          <IconInfo className="kv-icon" />
        </button>
        <span role="tooltip" id="voice-spoken-info">
          {t("modeSpokenHelp")}
        </span>
      </span>
      <Switch
        id="voice-plugin-spoken-replies"
        data-testid="voice-plugin-spoken-replies"
        checked={settings.spokenReplies}
        onCheckedChange={(spokenReplies: boolean) => save({ spokenReplies })}
      />
    </div>
  );
}

function AgentSettings({
  admin,
  form,
  settings,
  save,
}: VoicePreferences & { admin: boolean; form: InstallationForm }) {
  return (
    <ModeCard
      mode="agent"
      enabled={settings.agentEnabled}
      onChange={(agentEnabled) => save({ agentEnabled })}
    >
      {settings.agentEnabled && (
        <>
          <SelectField<RealtimeModel>
            id="voice-plugin-realtime-model"
            label={t("settingsRealtimeModelLabel")}
            help={t("settingsRealtimeModelHelp")}
            selected={settings.realtimeModel}
            options={REALTIME_MODELS.map((value) => ({ value, label: t(MODEL_LABELS[value]) }))}
            onChange={(realtimeModel) => save({ realtimeModel })}
          />
          <ProviderTest
            key={settings.realtimeModel + ":" + (form?.savedRevision ?? 0)}
            model={settings.realtimeModel}
            dirty={form?.dirty}
          />
          <SpokenReplies settings={settings} save={save} />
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
          <FollowTasks
            mode="agent"
            enabled={settings.agentFollowsTasks}
            onChange={(agentFollowsTasks) => save({ agentFollowsTasks })}
          />
        </>
      )}
      {admin ? (
        <details className="kv-card-fold" data-testid="voice-openai-setup">
          <summary>{t("modeOpenAISetup")}</summary>
          <OpenAISetup form={form} />
        </details>
      ) : (
        <p className="kv-help" data-testid="voice-plugin-realtime-provider">
          {t("settingsRealtimeGuidance")}
        </p>
      )}
    </ModeCard>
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

      <SwitchRow
        compact
        id="voice-plugin-enabled"
        testId="voice-plugin-enabled"
        label={t("settingsEnabledLabel")}
        help={t("settingsEnabledHelp")}
        checked={settings.enabled}
        onChange={(enabled) => save({ enabled })}
      />

      {settings.enabled && (
        <>
          <div className="kv-toolbar-settings">
            <h3 className="kv-mode-title" id="voice-toolbar-label">
              {t("modeToolbar")}
            </h3>
            <div className="kv-toolbar-choice" role="group" aria-labelledby="voice-toolbar-label">
              {(["separate", "combined"] as const).map((toolbar) => (
                <button
                  key={toolbar}
                  type="button"
                  aria-pressed={settings.toolbar === toolbar}
                  onClick={() => save({ toolbar })}
                >
                  {t(toolbar === "separate" ? "modeSeparate" : "modeCombined")}
                </button>
              ))}
            </div>
          </div>
          <DeviceSettings settings={settings} save={save} />
          <CloudSettings settings={settings} save={save} form={slotProps?.installationForm} />
          <AgentSettings
            settings={settings}
            save={save}
            form={slotProps?.installationForm}
            admin={slotProps?.isAdministrator ?? true}
          />
          <p className="kv-mode-note">{t("modeFollowNote")}</p>
          <RecordingPreferences
            settings={settings}
            save={save}
            shortcutLink={slotProps?.shortcutLink?.("toggle-dictation") ?? null}
          />
        </>
      )}
      {!settings.enabled && slotProps?.installationForm && (
        <details className="kv-advanced">
          <summary>{t("modeOpenAISetup")}</summary>
          <OpenAISetup form={slotProps.installationForm} />
        </details>
      )}
      {host().api.supportsCostEstimates && (
        <details className="kv-fold" onToggle={(e) => setShowHistory(e.currentTarget.open)}>
          <summary style={{ cursor: "pointer", paddingBlock: 10, fontSize: 14, fontWeight: 500 }}>
            {t("usageTitle")}
          </summary>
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
    </div>
  );
}
