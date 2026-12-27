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
  SettingsSection?: UiComponent;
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

/** A settings group; host-owned on current Kandev, structural fallback before it. */
function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  const SettingsSection = ui().SettingsSection;
  if (SettingsSection) {
    return (
      <div data-testid={`voice-plugin-section-${id}`}>
        <SettingsSection title={title} description={description}>
          {children}
        </SettingsSection>
      </div>
    );
  }
  return (
    <section
      className="kv-settings-section"
      aria-labelledby={`voice-plugin-section-${id}`}
      data-testid={`voice-plugin-section-${id}`}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "1rem",
        paddingTop: "1.25rem",
        borderTop: "1px solid var(--border)",
      }}
    >
      <header className="kv-settings-heading">
        <h3 id={`voice-plugin-section-${id}`} style={{ margin: 0 }}>
          {title}
        </h3>
        <p style={{ margin: "0.25rem 0 0", color: "var(--muted-foreground)" }}>{description}</p>
      </header>
      <div className="kv-settings-rows" style={{ display: "grid", gap: 0 }}>
        {children}
      </div>
    </section>
  );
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
  help: string;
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
            aria-describedby={`${id}-help`}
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
  help: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  testId: string;
}) {
  const { Switch } = ui();
  return (
    <SettingsRowView
      label={label}
      description={help}
      descriptionId={`${id}-help`}
      controlId={id}
      touchTarget="switch"
      testId={`${testId}-row`}
      control={
        <Switch
          id={id}
          data-testid={testId}
          aria-describedby={`${id}-help`}
          checked={checked}
          onCheckedChange={onChange}
          className="kv-cursor-pointer"
        />
      }
    />
  );
}

type EngineOption = {
  value: VoiceEngine;
  labelKey: StringKey;
  helpKey: StringKey;
  available: boolean;
};

function engineOptions(relayAvailable: boolean | null): EngineOption[] {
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
    {
      value: "whisperServer",
      labelKey: "settingsEngineWhisperServer",
      helpKey: "settingsEngineWhisperServerHelp",
      available: caps.audioCapture && relayAvailable !== false,
    },
  ];
}

const MODEL_LABELS: Record<RealtimeModel, StringKey> = {
  default: "settingsRealtimeModelDefault",
  "gpt-realtime-2.1-mini": "settingsRealtimeModelMini",
  "gpt-realtime-2.1": "settingsRealtimeModelFull",
};

function DictationSection({
  settings,
  save,
  shortcutLink,
}: {
  settings: VoiceSettings;
  save: (patch: Parameters<typeof updateSettings>[0]) => void;
  shortcutLink: PluginShortcutLink | null;
}) {
  const coarsePointer = useCoarsePointer();
  const relayAvailable = useServerRelayAvailable();
  const caps = detectVoiceCapabilities();
  const engines = engineOptions(relayAvailable);
  const selected = engines.find((option) => option.value === settings.engine)!;
  const engineHelp = t(selected.helpKey);
  const engine = selected.available
    ? resolveActiveEngine(settings.engine, caps, relayAvailable === true)
    : null;
  const whisperAvailable = engine === "whisperWeb";
  const secure = window.isSecureContext !== false;

  return (
    <Section
      id="dictation"
      title={t("settingsDictationTitle")}
      description={t("settingsDictationDescription")}
    >
      <SwitchRow
        id="voice-plugin-show-dictation-button"
        testId="voice-plugin-show-dictation-button"
        label={t("settingsShowDictationButton")}
        help={t("settingsShowDictationButtonHelp")}
        checked={settings.showDictationButton}
        onChange={(showDictationButton) => save({ showDictationButton })}
      />

      <SelectField
        id="voice-plugin-language"
        label={t("settingsLanguageLabel")}
        help={t("settingsLanguageHelp")}
        selected={settings.language}
        options={[{ value: "auto", label: t("settingsLanguageAuto") }, ...LANGUAGE_OPTIONS]}
        onChange={(language) => save({ language })}
      />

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

      {secure &&
        (engine ? (
          <DictationCheck
            key={[settings.engine, engine, settings.language, settings.whisperWebModel].join(":")}
            touch={coarsePointer}
            engine={engine}
            settings={settings}
          />
        ) : (
          <p role="status" className="kv-note" data-testid="voice-plugin-no-engine">
            {settings.engine === "whisperServer" && relayAvailable !== true
              ? t(relayAvailable === null ? "testProbing" : "settingsRelayUnconfigured")
              : t(settings.engine === "auto" ? "settingsNoEngine" : "testUnavailable")}
          </p>
        ))}

      <details className="kv-fold">
        <summary
          style={{
            cursor: "pointer",
            paddingBlock: 10,
            fontSize: 14,
            fontWeight: 500,
            minHeight: coarsePointer ? 44 : 28,
          }}
        >
          {t("settingsRecording")}
        </summary>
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
      </details>
    </Section>
  );
}

function ProviderTest({ model, dirty }: { model: CallModel; dirty?: boolean }) {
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
        {t("testConnection")}
      </TestButton>
      <span role="status">
        {dirty
          ? t("settingsSaveBeforeTest")
          : {
              ready: t("providerReady"),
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

function OpenAISetup({ form, model }: { form: InstallationForm; model: CallModel }) {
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
      <ProviderTest key={model + ":" + (form?.savedRevision ?? 0)} model={model} dirty={form?.dirty} />
    </div>
  );
}

function VoiceConversationsSection({
  admin,
  form,
  settings,
  save,
}: {
  admin: boolean;
  form?: InstallationForm;
  settings: VoiceSettings;
  save: (patch: Parameters<typeof updateSettings>[0]) => void;
}) {
  return (
    <Section
      id="voice-conversations"
      title={t("settingsRealtimeConnectionLabel")}
      description={t("settingsVoiceConversationsDescription")}
    >
      {admin ? (
        <OpenAISetup form={form} model={settings.draftBeforeSending ? DRAFT_MODEL : settings.realtimeModel} />
      ) : (
        <p className="kv-help" data-testid="voice-plugin-realtime-provider">
          {t("settingsRealtimeGuidance")}
        </p>
      )}
      <h4 style={{ paddingTop: 12, fontSize: 14, fontWeight: 500 }}>{t("settingsPersonalVoice")}</h4>
      <SwitchRow
        id="voice-plugin-live-draft"
        testId="voice-plugin-live-draft"
        label={t("settingsLiveDraft")}
        help={t("settingsLiveDraftHelp")}
        checked={settings.draftBeforeSending}
        onChange={(draftBeforeSending) => save({ draftBeforeSending })}
      />
      {!settings.draftBeforeSending && <SelectField<RealtimeModel>
        id="voice-plugin-realtime-model"
        label={t("settingsRealtimeModelLabel")}
        help={t("settingsRealtimeModelHelp")}
        selected={settings.realtimeModel}
        options={REALTIME_MODELS.map((value) => ({ value, label: t(MODEL_LABELS[value]) }))}
        onChange={(realtimeModel) => save({ realtimeModel })}
      />}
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
      {!settings.draftBeforeSending && <SwitchRow
        id="voice-plugin-spoken-replies"
        testId="voice-plugin-spoken-replies"
        label={t("settingsSpokenReplies")}
        help={t("settingsSpokenRepliesHelp")}
        checked={settings.spokenReplies}
        onChange={(spokenReplies) => save({ spokenReplies })}
      />}
      {!settings.draftBeforeSending && settings.spokenReplies && <SelectField<RealtimeVoice>
        id="voice-plugin-coordinator-voice"
        label={t("settingsCoordinatorVoiceLabel")}
        help={t("settingsCoordinatorVoiceHelp")}
        selected={settings.coordinatorVoice}
        options={REALTIME_VOICES.map((value) => ({
          value,
          label: value.charAt(0).toUpperCase() + value.slice(1),
        }))}
        onChange={(coordinatorVoice) => save({ coordinatorVoice })}
      />}
    </Section>
  );
}

export type VoiceSettingsPageProps = {
  slotProps?: PluginPersonalSettingsSlotProps;
};

export function VoiceSettingsPage(props?: VoiceSettingsPageProps) {
  const slotProps = props?.slotProps;
  const touch = useCoarsePointer();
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
      style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}
    >
      {!secureContext && (
        <Alert variant="destructive">
          <AlertDescription>{t("settingsInsecureContext")}</AlertDescription>
        </Alert>
      )}

      <SwitchRow
        id="voice-plugin-enabled"
        testId="voice-plugin-enabled"
        label={t("settingsEnabledLabel")}
        help={t("settingsEnabledHelp")}
        checked={settings.enabled}
        onChange={(enabled) => save({ enabled })}
      />

      {settings.enabled && (
        <DictationSection
          settings={settings}
          save={save}
          shortcutLink={slotProps?.shortcutLink?.("toggle-dictation") ?? null}
        />
      )}
      {(settings.enabled || slotProps?.installationForm) && (
        <details className="kv-fold">
          <summary
            style={{
              cursor: "pointer",
              paddingBlock: 10,
              fontSize: 14,
              fontWeight: 500,
              minHeight: touch ? 44 : 28,
            }}
          >
            {t("settingsVoiceConversationsTitle")}
          </summary>
          <VoiceConversationsSection
            admin={slotProps?.isAdministrator ?? true}
            form={slotProps?.installationForm}
            settings={settings}
            save={save}
          />
        </details>
      )}
      {host().api.supportsCostEstimates && <details className="kv-fold" onToggle={e => setShowHistory(e.currentTarget.open)}>
        <summary style={{ cursor: "pointer", paddingBlock: 10, fontSize: 14, fontWeight: 500 }}>{t("usageTitle")}</summary>
        <SwitchRow id="voice-track-costs" testId="voice-track-costs"
          label={t("usageTrack")}
          help={t("usageTrackHelp")}
          checked={settings.trackCosts} onChange={trackCosts => save({ trackCosts })} />
        {showHistory && <CostHistory />}
      </details>}
    </div>
  );
}
