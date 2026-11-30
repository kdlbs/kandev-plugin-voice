import { createContext, createElement, Fragment, useContext, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { resetSettingsStore, SETTINGS_KEY, SETTINGS_SCOPE_ID } from "./settings";
import { VoiceSettingsPage } from "./settings-page";
import { installFakeHost } from "./test-host";

const SelectContext = createContext({ value: "", onValueChange: (_value: string) => {} });

function Select({ value, onValueChange, children }: {
  value: string; onValueChange(value: string): void; children: ReactNode;
}) {
  return createElement(SelectContext.Provider, { value: { value, onValueChange } }, children);
}

function Option({ value, children }: { value: string; children: ReactNode }) {
  const { onValueChange } = useContext(SelectContext);
  return createElement("button", { onClick: () => onValueChange(value) }, children);
}

afterEach(() => {
  cleanup();
  resetSettingsStore();
});

it("separates transcription from OpenAI Realtime preferences and saves the model choice", async () => {
  const host = installFakeHost({
    ui: {
      Card: "div", CardContent: "div", CardDescription: "p", CardHeader: "div", CardTitle: "h2",
      Label: "label", Switch: () => null, Separator: "hr",
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  render(createElement(VoiceSettingsPage));
  const transcription = await screen.findByRole("region", { name: "Transcription" });
  const liveVoice = screen.getByRole("region", { name: "Voice mode" });
  expect(within(transcription).getByLabelText("Dictation engine")).toBeTruthy();
  expect(within(transcription).queryByLabelText("OpenAI Realtime model")).toBeNull();
  expect(within(liveVoice).getByLabelText("OpenAI Realtime model").textContent).toBe("default");
  fireEvent.click(within(liveVoice).getByRole("button", { name: "GPT-Realtime-2.1" }));
  await waitFor(() => expect(
    host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`),
  ).toMatchObject({ realtimeModel: "gpt-realtime-2.1", engine: "auto" }));
});
