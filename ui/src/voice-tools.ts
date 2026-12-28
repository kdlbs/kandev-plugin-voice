export const ASK_AGENT = "ask_agent";
export const ANSWER_IN_VOICE = "answer_in_voice";
export const WAIT_FOR_AGENT = "wait_for_agent";
export const GET_AGENT_ACTIVITY = "get_agent_activity";
export const INTERRUPT_AGENT = "interrupt_agent";

export const VOICE_TOOLS = [
  { id: ASK_AGENT, label: "voiceToolSend", help: "voiceToolSendHelp" },
  { id: ANSWER_IN_VOICE, label: "voiceToolAnswer", help: "voiceToolAnswerHelp" },
  { id: WAIT_FOR_AGENT, label: "voiceToolWait", help: "voiceToolWaitHelp" },
  { id: GET_AGENT_ACTIVITY, label: "voiceToolActivity", help: "voiceToolActivityHelp" },
  { id: INTERRUPT_AGENT, label: "voiceToolStop", help: "voiceToolStopHelp" },
] as const;
