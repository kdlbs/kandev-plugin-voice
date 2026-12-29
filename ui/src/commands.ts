import type { PluginComposerCapability } from "./host";
import { getSettings } from "./settings";

export type VoiceCommand = "send" | "stop" | "newline" | "undo" | "clear";
type Abilities = Pick<PluginComposerCapability, "insertLineBreak" | "undo" | "clear">;

// "Kandev" is not in any speech model's vocabulary. "Can dev" and "Kan dev"
// are the usual results, so both spellings start a command.
const NAMES = ["kandev", "candev"];
const COMMANDS: Record<VoiceCommand, string[]> = {
  send: ["send", "send message", "envia", "enviar"],
  stop: ["stop listening", "para de ouvir"],
  newline: ["new line", "nova linha"],
  undo: ["undo", "undo that", "desfazer", "anular"],
  clear: ["clear", "clear draft", "limpar"],
};

function normalize(text: string) {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/^([kc]an) dev\b/, "$1dev");
}

/** Too short a phrase would send by accident, so one word is never enough. */
export function validSendPhrase(phrase: string) {
  return normalize(phrase).split(" ").length >= 2;
}

function phrases(composer: Abilities): [string, VoiceCommand][] {
  const { sendPhrase, voiceCommands } = getSettings();
  const result: [string, VoiceCommand][] = [];
  const available: VoiceCommand[] = ["send"];
  if (voiceCommands) {
    available.push("stop");
    if (composer.insertLineBreak) available.push("newline");
    if (composer.undo) available.push("undo");
    if (composer.clear) available.push("clear");
  }
  for (const name of NAMES) {
    for (const command of available) {
      for (const words of COMMANDS[command]) result.push([`${name} ${words}`, command]);
    }
  }
  if (validSendPhrase(sendPhrase)) result.push([normalize(sendPhrase), "send"]);
  return result;
}

/** Matches only when the command is everything that was said. */
export function parseCommand(text: string, composer: Abilities = {}): VoiceCommand | undefined {
  const spoken = normalize(text);
  return phrases(composer).find(([phrase]) => phrase === spoken)?.[1];
}

/** True while streamed words could still turn out to be a command. */
export function mayBecomeCommand(text: string, composer: Abilities = {}) {
  const spoken = normalize(text).replaceAll(" ", "");
  return phrases(composer).some(([phrase]) => phrase.replaceAll(" ", "").startsWith(spoken));
}
