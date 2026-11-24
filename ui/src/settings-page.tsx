/**
 * Settings > Plugins > Voice Mode. Personal transcription and voice preferences.
 * The host renders administrator credentials and defaults in its config form.
 */
import { useCallback, useEffect, useState } from "react";
import { host } from "./host";
import { detectVoiceCapabilities } from "./capabilities";
import { LANGUAGE_OPTIONS } from "./languages";
import { formatApproxSize, WHISPER_WEB_MODELS } from "./models";
import { t, type StringKey } from "./strings";
import {
  REALTIME_MODELS,
  REALTIME_VOICES,
  updateSettings,
  type RealtimeModel,
  type RealtimeVoice,
  type VoiceEngine,
  type VoiceSettings,
  type VoiceActivationMode,
  type WhisperWebModelSize,
} from "./settings";
import { useServerRelayAvailable, useVoiceSettings } from "./use-dictation";

type UiExports = {
  Card: React.ComponentType<Record<string, unknown>>;
  CardContent: React.ComponentType<Record<string, unknown>>;
  CardDescription: React.ComponentType<Record<string, unknown>>;
  CardHeader: React.ComponentType<Record<string, unknown>>;
  CardTitle: React.ComponentType<Record<string, unknown>>;
  Label: React.ComponentType<Record<string, unknown>>;
  Switch: React.ComponentType<Record<string, unknown>>;
  Select: React.ComponentType<Record<string, unknown>>;
  SelectContent: React.ComponentType<Record<string, unknown>>;
  SelectItem: React.ComponentType<Record<string, unknown>>;
  SelectTrigger: React.ComponentType<Record<string, unknown>>;
  SelectValue: React.ComponentType<Record<string, unknown>>;
  Alert: React.ComponentType<Record<string, unknown>>;
  AlertDescription: React.ComponentType<Record<string, unknown>>;
};

function ui(): UiExports {
  return host().ui as unknown as UiExports;
}

/** One labelled control with its always-visible explanation underneath. */
function Field({
  label,
  help,
  htmlFor,
  children,
}: {
  label: string;
  help: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  const { Label } = ui();
  return (
    <div className="kv-field">
      <Label key="label" htmlFor={htmlFor}>{label}</Label>
      {children}
      <p key="help" id={`${htmlFor}-help`} className="kv-help">{help}</p>
    </div>
  );
}

function ToggleField({
  label,
  help,
  checked,
  onChange,
  testId,
}: {
  label: string;
  help: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  testId: string;
}) {
  const { Label, Switch } = ui();
  return (
    <div className="kv-field">
      <div key="row" className="kv-field__row">
        <Label key="label" htmlFor={testId}>{label}</Label>
        <Switch
          key="switch"
          id={testId}
          data-testid={testId}
          aria-describedby={`${testId}-help`}
          checked={checked}
          onCheckedChange={onChange}
          className="kv-cursor-pointer"
        />
      </div>
      <p key="help" id={`${testId}-help`} className="kv-help">{help}</p>
    </div>
  );
}

type EngineOption = { value: VoiceEngine; labelKey: StringKey; helpKey: StringKey; available: boolean };

function engineOptions(relayAvailable: boolean | null): EngineOption[] {
  const caps = detectVoiceCapabilities();
  return [
    { value: "auto", labelKey: "settingsEngineAuto", helpKey: "settingsEngineAutoHelp", available: true },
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

type SelectOption<T extends string> = { value: T; label: string };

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
    <Field label={label} help={help} htmlFor={id}>
      <Select key="select" value={selected} onValueChange={(value: string) => {
        const option = options.find((item) => item.value === value);
        if (option) onChange(option.value);
      }}>
        <SelectTrigger
          key="trigger"
          id={id}
          aria-describedby={`${id}-help`}
          className="kv-settings-select kv-cursor-pointer"
          data-testid={id}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent key="options">
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} className="kv-cursor-pointer">
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

const MODEL_LABELS: Record<RealtimeModel, StringKey> = {
  default: "settingsRealtimeModelDefault",
  "gpt-realtime-2.1-mini": "settingsRealtimeModelMini",
  "gpt-realtime-2.1": "settingsRealtimeModelFull",
};

function TranscriptionSettings({
  settings,
  save,
}: {
  settings: VoiceSettings;
  save: (patch: Parameters<typeof updateSettings>[0]) => void;
}) {
  const { Alert, AlertDescription } = ui();
  const relayAvailable = useServerRelayAvailable();
  const engines = engineOptions(relayAvailable);
  const activeEngine = engines.find((engine) => engine.value === settings.engine);
  const size = formatApproxSize(WHISPER_WEB_MODELS.base.approxBytes);

  return (
    <section aria-labelledby="kv-settings-transcription" className="kv-settings-section">
      <header key="heading" className="kv-settings-heading">
        <h3 key="title" id="kv-settings-transcription">{t("settingsTranscriptionTitle")}</h3>
        <p key="description">{t("settingsTranscriptionDescription")}</p>
      </header>

      {relayAvailable === false && (
        <Alert key="relay">
          <AlertDescription>{t("settingsRelayUnconfigured")}</AlertDescription>
        </Alert>
      )}

      <div key="controls" className="kv-settings-grid">
        <SelectField<VoiceEngine>
          key="engine"
          id="voice-plugin-engine"
          label={t("settingsEngineLabel")}
          help={activeEngine ? t(activeEngine.helpKey, { size }) : t("settingsEngineHelp")}
          selected={settings.engine}
          options={engines.map((engine) => ({
            value: engine.value,
            label: t(engine.labelKey) + (engine.available ? "" : ` (${t("settingsEngineUnavailable")})`),
          }))}
          onChange={(engine) => save({ engine })}
        />

        <SelectField
          key="language"
          id="voice-plugin-language"
          label={t("settingsLanguageLabel")}
          help={t("settingsLanguageHelp")}
          selected={settings.language}
          options={[{ value: "auto", label: t("settingsLanguageAuto") }, ...LANGUAGE_OPTIONS]}
          onChange={(language) => save({ language })}
        />

        <SelectField<WhisperWebModelSize>
          key="whisper-model"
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

        <SelectField<VoiceActivationMode>
          key="activation"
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
      </div>

      <ToggleField
        key="auto-send"
        testId="voice-plugin-auto-send"
        label={t("settingsAutoSendLabel")}
        help={t("settingsAutoSendHelp")}
        checked={settings.autoSend}
        onChange={(autoSend) => save({ autoSend })}
      />
      <p key="shortcut" className="kv-help">{t("settingsShortcutHint")}</p>
    </section>
  );
}

function RealtimeSettings({
  settings,
  save,
}: {
  settings: VoiceSettings;
  save: (patch: Parameters<typeof updateSettings>[0]) => void;
}) {
  return (
    <section aria-labelledby="kv-settings-voice" className="kv-settings-section">
      <header key="heading" className="kv-settings-heading">
        <h3 key="title" id="kv-settings-voice">{t("settingsRealtimeTitle")}</h3>
        <p key="description">{t("settingsRealtimeDescription")}</p>
      </header>
      <div key="provider" className="kv-settings-provider" role="group" aria-labelledby="kv-settings-openai">
        <h4 key="title" id="kv-settings-openai">{t("settingsRealtimeProvider")}</h4>
        <div key="controls" className="kv-settings-grid">
          <SelectField<RealtimeModel>
            key="realtime-model"
            id="voice-plugin-realtime-model"
            label={t("settingsRealtimeModelLabel")}
            help={t("settingsRealtimeModelHelp")}
            selected={settings.realtimeModel}
            options={REALTIME_MODELS.map((value) => ({ value, label: t(MODEL_LABELS[value]) }))}
            onChange={(realtimeModel) => save({ realtimeModel })}
          />

          <SelectField<RealtimeVoice>
            key="voice"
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
        </div>
      </div>
    </section>
  );
}

export function VoiceSettingsPage() {
  const { Alert, AlertDescription, Card, CardContent, CardDescription, CardHeader, CardTitle } = ui();
  const settings = useVoiceSettings();
  const [secureContext, setSecureContext] = useState(true);

  useEffect(() => {
    setSecureContext(typeof window === "undefined" ? true : window.isSecureContext);
  }, []);

  const save = useCallback((patch: Parameters<typeof updateSettings>[0]) => {
    void updateSettings(patch).catch(() => host().toast.error(t("settingsSaveFailed")));
  }, []);

  return (
    <Card data-testid="voice-plugin-settings">
      <CardHeader key="header">
        <CardTitle key="title">{t("settingsTitle")}</CardTitle>
        <CardDescription key="description">{t("settingsSubtitle")}</CardDescription>
      </CardHeader>
      <CardContent key="content" className="kv-settings">
        {!secureContext && (
          <Alert key="security" variant="destructive">
            <AlertDescription>{t("settingsInsecureContext")}</AlertDescription>
          </Alert>
        )}

        <ToggleField
          key="enable"
          testId="voice-plugin-enabled"
          label={t("settingsEnabledLabel")}
          help={t("settingsEnabledHelp")}
          checked={settings.enabled}
          onChange={(enabled) => save({ enabled })}
        />

        <TranscriptionSettings key="transcription" settings={settings} save={save} />
        <RealtimeSettings key="realtime" settings={settings} save={save} />
      </CardContent>
    </Card>
  );
}
