/**
 * Plugin-owned copy.
 *
 * Kandev has no host i18n API for plugins yet (deliberately: see
 * docs/specs/plugins/voice-extraction-host.md, "Plugin localization is a
 * separately scoped prerequisite"). Rather than hardcode literals across the
 * components, every string lives here behind a `t()` that already takes a key
 * and interpolation values. When the host does publish a locale API, this
 * module is the only file that has to learn about it.
 */

const EN = {
  // Composer action
  actionLabelIdle: "Start dictation",
  actionLabelRequesting: "Requesting microphone permission",
  actionLabelRecording: "Stop dictation",
  actionLabelProcessing: "Transcribing dictation",
  tooltipIdle: "Dictate",
  tooltipRequesting: "Requesting microphone",
  tooltipRecording: "Stop recording",
  tooltipProcessing: "Transcribing",
  tooltipHold: "{{tooltip}} (hold to talk)",
  tooltipDownloading: "Downloading {{modelLabel}} ({{pct}}%)",
  unavailableTitle: "Dictation unavailable",
  unavailableTapForDetails: "Dictation unavailable. Select for details.",
  unavailableInsecure:
    "Microphone access needs a secure page. Open kandev over https:// or on http://localhost.",
  unavailableBrowser: "This browser has no dictation engine kandev can use.",
  unavailableHere: "Dictation is not available here.",
  modelDownloading: "Downloading {{modelLabel}}",

  // Voice conversation
  chatVoiceCheckingAccess: "Checking voice access",
  chatVoiceAccessTimedOut: "Kandev did not finish checking voice access. Check your connection and try again.",
  chatVoiceAwaitingMicrophone: "Ready to request microphone access",
  chatVoiceEnableMicrophone: "Enable microphone",
  chatVoiceEnableTimedOut: "Microphone access was not started. Try again and select Enable microphone.",
  chatVoiceMicrophonePermissionHelp: "Allow the microphone in your browser’s permission prompt. If it does not appear, check the site controls next to the address bar.",
  chatVoiceStartupFailed: "Voice conversation unavailable",
  chatVoiceRetry: "Try again",
  chatVoiceDismiss: "Dismiss",
  chatVoiceAccessDenied: "Voice conversations on this host require administrator access.",
  chatVoiceMuteShort: "Mute",
  chatVoiceUnmuteShort: "Unmute",
  chatVoiceEndShort: "End",
  chatVoicePanel: "Voice conversation",
  chatVoicePlay: "Play reply",
  chatVoiceStart: "Talk to agent",
  chatVoiceStop: "End voice conversation",
  chatVoiceAlreadyActive: "End the active voice conversation before starting another.",
  coordinatorVoiceStart: "Ask coordinator by voice",
  coordinatorVoiceStop: "Stop coordinator voice",
  coordinatorVoiceRequesting: "Waiting for microphone access",
  coordinatorVoicePreparing: "Preparing the WebRTC offer",
  coordinatorVoiceSignaling: "Requesting an OpenAI Realtime session",
  coordinatorVoiceConnecting: "Connecting the audio",
  coordinatorVoiceInitializing: "Preparing the Realtime voice session",
  coordinatorVoiceListening: "Listening",
  coordinatorVoiceProcessing: "Processing your message",
  coordinatorVoiceWaiting: "Waiting for the agent. You can keep speaking",
  coordinatorVoicePreparingReply: "Preparing the spoken reply",
  coordinatorVoiceSpeaking: "Playing the reply. Speak to interrupt",
  coordinatorVoiceMute: "Mute microphone",
  coordinatorVoiceUnmute: "Unmute microphone",
  coordinatorVoiceMuted: "Microphone muted",
  coordinatorVoiceWaitingMuted: "Waiting for the agent",
  coordinatorVoiceSpeakingMuted: "Playing the reply",
  coordinatorVoicePlayRequired: "Press play to hear the reply",
  coordinatorVoiceBrowser: "Voice conversations need microphone access and WebRTC on a secure page.",
  coordinatorVoiceUnavailable: "Configure an OpenAI API key in Voice Mode settings to start a voice conversation.",
  coordinatorVoiceFailed: "OpenAI Realtime could not complete the voice turn.",
  coordinatorVoicePermissionDenied: "Allow microphone access for this site in your browser settings, then try again.",
  coordinatorVoicePermissionTimedOut: "The microphone did not open in time. Check this site’s microphone permission in your browser’s site controls, then try again.",
  coordinatorVoiceMicrophoneUnsupported: "This browser could not capture microphone audio in this context. Open Kandev directly in a browser with microphone support.",
  coordinatorVoiceMicrophoneBusy: "The microphone could not be opened. Close other apps that may be using it and check your system microphone permissions.",
  coordinatorVoiceMicrophoneMissing: "No microphone was found. Connect or enable one in your system settings, then try again.",
  coordinatorVoiceMicrophoneAttachFailed: "The browser could not connect your microphone to the call. Check that the microphone is available, then try again.",
  coordinatorVoiceOfferFailed: "The browser could not prepare a WebRTC offer. Reload Kandev and try again.",
  coordinatorVoiceOfferTimedOut: "The browser timed out preparing the WebRTC offer. Check your network and try again.",
  coordinatorVoiceSignalingFailed: "The voice signaling request failed (HTTP {{status}}). Check the Voice Mode plugin and try again.",
  coordinatorVoiceSignalingTimedOut: "The Voice Mode relay took too long to create an OpenAI Realtime session. Try again.",
  coordinatorVoiceRelayUnreachable: "The browser could not reach Kandev’s Voice Mode relay. Check your connection to Kandev and try again.",
  coordinatorVoiceRelayUnavailable: "The Voice Mode relay is unavailable. Check that the plugin is enabled and its OpenAI API key is configured.",
  coordinatorVoiceRelayAccess: "Kandev denied access to the voice relay. Sign in again and check your workspace access.",
  coordinatorVoiceKeyRejected: "OpenAI denied access to Realtime. Check the OpenAI API key and its project permissions in Voice Mode settings.",
  coordinatorVoiceRateLimited: "OpenAI limited the Realtime request. Check your OpenAI project’s usage limits or retry shortly.",
  coordinatorVoiceQuotaExceeded: "The OpenAI project has insufficient quota. Check billing and credits for the API key’s project.",
  coordinatorVoiceModelInvalid: "The Realtime model selection is invalid. Choose a supported model or update the installation default in Voice Mode settings.",
  coordinatorVoiceModelUnavailable: "The Realtime model is unavailable. Check that your OpenAI project has access to the Realtime model.",
  coordinatorVoiceOfferRejected: "OpenAI rejected the WebRTC offer. Reload Kandev and try again with a current browser.",
  coordinatorVoiceProviderUnavailable: "OpenAI Realtime is temporarily unavailable. Try again shortly.",
  coordinatorVoiceAnswerFailed: "The browser could not apply the WebRTC answer. Try again with a current browser.",
  coordinatorVoiceTransportTimedOut: "WebRTC timed out while connecting the audio. Check whether your network allows WebRTC and try again.",
  coordinatorVoiceSessionTimedOut: "WebRTC connected, but the OpenAI voice session did not become ready. Retry shortly.",
  coordinatorVoiceTransportFailed: "WebRTC failed to connect or lost audio. Check whether your network allows WebRTC and try again.",
  coordinatorVoiceConnectionLost: "The OpenAI Realtime connection closed. Start another voice turn to reconnect.",
  coordinatorVoiceNoQuestion: "No message was sent to the agent. Start the microphone and say your message again.",
  coordinatorVoiceNoReply: "There was no completed agent reply to read aloud.",
  coordinatorVoiceTimedOut: "The voice conversation timed out.",
  coordinatorVoiceAudio: "Agent reply audio",

  // Errors
  errPermissionDenied: "Microphone permission denied.",
  errNoSpeech: "No speech detected. Try again.",
  errSpeechNetwork: "Speech recognition lost its network connection.",
  errNoMicrophone: "No microphone was found.",
  errSpeechGeneric: "Speech recognition error: {{code}}",
  errRecordingStart: "Could not start recording.",
  errRelayNotConfigured:
    "Server transcription has no API key. Pick Browser speech or In-browser Whisper in Voice Mode settings.",
  errRecordingTooLong: "That recording is too long to transcribe. Try a shorter one.",
  errTranscriptionFailed: "Transcription failed. Please try again.",
  errWhisperFailed: "In-browser Whisper could not transcribe that recording.",
  errComposerGone: "The composer moved on before the transcript was ready.",

  // Settings page
  settingsTitle: "Voice preferences",
  settingsSubtitle: "Dictate into Kandev composers or talk with an agent through OpenAI Realtime.",
  settingsEnabledLabel: "Enable Voice Mode",
  settingsEnabledHelp:
    "Enables dictation, its keyboard shortcut, and voice conversations with agents.",
  settingsDictationTitle: "Dictation",
  settingsDictationDescription: "Turn a recording into text in the composer.",
  settingsVoiceConversationsTitle: "Voice conversations",
  settingsVoiceConversationsDescription:
    "Talk with the agent and hear its replies as they arrive.",
  settingsAdvanced: "Advanced",
  settingsShortcutLabel: "Keyboard shortcut",
  settingsShortcutHelp: "Change the key that starts or stops dictation in the focused composer.",
  settingsShortcutAction: "Edit dictation shortcut",
  settingsShortcutFallback: "Use Keyboard shortcuts below to change the dictation key.",
  settingsTouchModeHelp:
    "Tap to start or stop recording. This phone view does not change your saved desktop recording mode.",
  settingsNoEngine: "This browser has no dictation engine Kandev can use.",
  settingsRealtimeConnectionLabel: "OpenAI Realtime",
  settingsRealtimeGuidance:
    "Uses the OpenAI Realtime key configured by an administrator in Installation settings.",
  settingsRealtimeProvider: "OpenAI Realtime",
  settingsRealtimeModelLabel: "OpenAI Realtime model",
  settingsRealtimeModelHelp: "Applies to your next voice conversation. The installation default is set by an administrator.",
  settingsRealtimeModelDefault: "Installation default",
  settingsRealtimeModelMini: "GPT-Realtime-2.1 mini",
  settingsRealtimeModelFull: "GPT-Realtime-2.1",
  settingsCoordinatorVoiceLabel: "Voice",
  settingsCoordinatorVoiceHelp:
    "Sets how the agent sounds in your next voice conversation.",
  settingsEngineLabel: "Dictation engine",
  settingsEngineHelp:
    "Which recognizer turns your speech into text. Automatic picks the first one this browser can run, in the order listed below.",
  settingsEngineAuto: "Automatic",
  settingsEngineAutoHelp:
    "Browser speech first, then in-browser Whisper, then server transcription.",
  settingsEngineWebSpeech: "Browser speech",
  settingsEngineWebSpeechHelp:
    "Fastest and free, no download. Chromium browsers only, and the audio is sent to the browser vendor for recognition.",
  settingsEngineWhisperWeb: "In-browser Whisper",
  settingsEngineWhisperWebHelp:
    "Private: the audio never leaves this device. Downloads the model once ({{size}}) and needs a few seconds per recording.",
  settingsEngineWhisperServer: "Server transcription",
  settingsEngineWhisperServerHelp:
    "Uploads a dictation recording to your Kandev server, which sends it to the configured transcription endpoint.",
  settingsEngineUnavailable: "Not available in this browser.",
  settingsRelayUnconfigured:
    "An administrator can add an OpenAI transcription key in the plugin configuration to enable server transcription.",
  settingsLanguageLabel: "Language",
  settingsLanguageHelp:
    "The language you dictate in. Automatic follows this browser's language, which is wrong more often than picking explicitly if you speak a second language.",
  settingsLanguageAuto: "Automatic (browser language)",
  settingsModelLabel: "Whisper model",
  settingsModelHelp:
    "Bigger models are more accurate and slower, and are downloaded once per browser. Only used by the in-browser Whisper engine.",
  settingsModelOption: "{{label}} ({{size}})",
  settingsActivationLabel: "Start and stop recording",
  settingsActivationHelp:
    "Toggle starts on the first press and stops on the second. Hold records only while the button stays pressed. Touch devices always use toggle, because the system can reclaim a held finger mid-sentence.",
  settingsActivationToggle: "Press to start, press to stop",
  settingsActivationHold: "Hold to talk",
  settingsAutoSendLabel: "Send after dictation",
  settingsAutoSendHelp:
    "Submits the composer right after the transcript is inserted, with no chance to read it first. The composer's own rules still apply, so a blocked form is never submitted.",
  settingsShortcutHint:
    "The dictation shortcut is listed under Settings > Plugins > Voice Mode > Keyboard shortcuts.",
  settingsSaveFailed: "Could not save your Voice Mode settings.",
  settingsInsecureContext:
    "This page is not a secure context, so no engine can reach the microphone. Open kandev over https:// or on http://localhost.",
} as const;

export type StringKey = keyof typeof EN;

export function t(key: StringKey, values?: Record<string, string | number>): string {
  const template: string = EN[key];
  if (!values) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}
