import {
  createContext,
  createElement,
  Fragment,
  useContext,
  type ReactElement,
  type ReactNode,
} from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { DEFAULT_SETTINGS, resetSettingsStore, SETTINGS_KEY, SETTINGS_SCOPE_ID } from "./settings";
import { resetRelayProbe } from "./use-dictation";
import { VoiceSettingsPage, type VoiceSettingsPageProps } from "./settings-page";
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
  resetRelayProbe();
});

it("separates dictation from voice conversations and saves the advanced model choice", async () => {
  const host = installFakeHost({
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  render(createElement(VoiceSettingsPage));
  const dictation = await screen.findByRole("region", { name: "Dictation" });
  const liveVoice = screen.getByRole("region", { name: "Voice conversations" });
  expect(within(dictation).getByLabelText("Language")).toBeTruthy();
  expect(within(dictation).queryByLabelText("Dictation engine")).toBeNull();
  expect(within(liveVoice).getByLabelText("Voice").textContent).toBe("marin");

  fireEvent.click(screen.getByText("Advanced"));
  const advanced = screen.getByTestId("voice-plugin-advanced");
  expect(advanced.hasAttribute("open")).toBe(true);
  expect(within(advanced).getByLabelText("Dictation engine")).toBeTruthy();
  expect(within(advanced).getByLabelText("OpenAI Realtime model").textContent).toBe("default");
  fireEvent.click(within(advanced).getByRole("button", { name: "GPT-Realtime-2.1" }));
  await waitFor(() => expect(
    host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`),
  ).toMatchObject({ realtimeModel: "gpt-realtime-2.1", engine: "auto" }));
});

it("shows tap behavior on touch without changing the stored desktop mode", async () => {
  const host = installFakeHost({
    useResponsiveBreakpoint: () => ({ isMobile: true }),
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  host.storage.values.set(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`, {
    ...DEFAULT_SETTINGS,
    mode: "hold",
  });

  render(createElement(VoiceSettingsPage));

  const touchMode = await screen.findByTestId("voice-plugin-touch-mode");
  expect(within(touchMode).getByText(/Tap to start or stop recording/)).toBeTruthy();
  expect(screen.queryByTestId("voice-plugin-mode")).toBeNull();
  expect(host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`)).toMatchObject({
    mode: "hold",
  });
});

it("links the personal section to the declared dictation shortcut", async () => {
  installFakeHost({
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });

  render(
    createElement(VoiceSettingsPage as (props: VoiceSettingsPageProps) => ReactElement, {
      slotProps: {
        pluginId: "kandev-plugin-voice",
        status: "active",
        isAdministrator: false,
        shortcutLink: (bindingId: string) =>
          bindingId === "toggle-dictation"
            ? { href: "#plugin-shortcut-toggle", onClick: () => {} }
            : null,
      },
    }),
  );

  const link = await screen.findByTestId("voice-plugin-shortcut-link");
  expect(link.getAttribute("href")).toBe("#plugin-shortcut-toggle");
  expect(link.textContent).toBe("Edit dictation shortcut");
});

it.each([
  ["configured", 400],
  ["unconfigured", 503],
  ["pending", null],
] as const)("keeps Realtime guidance neutral when transcription is %s", async (_label, status) => {
  const host = installFakeHost({
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  if (status === null) {
    host.fetchMock.mockReturnValue(new Promise(() => undefined));
  } else {
    host.fetchMock.mockResolvedValue(new Response("{}", { status }));
  }

  render(createElement(VoiceSettingsPage));

  const realtime = await screen.findByTestId("voice-plugin-realtime-provider");
  expect(realtime.textContent).toContain("Uses the OpenAI Realtime key");
  expect(realtime.textContent).not.toMatch(/Ready|Setup needed/);
});

it("connects the select trigger to its help on the host row path", async () => {
  installFakeHost({
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
      SettingsRow: ({
        label,
        description,
        descriptionId,
        control,
        controlId,
      }: {
        label: string;
        description?: string;
        descriptionId?: string;
        control: ReactNode;
        controlId?: string;
      }) =>
        createElement(
          "div",
          null,
          createElement("label", { htmlFor: controlId }, label),
          createElement("p", { id: descriptionId }, description),
          control,
        ),
    },
  });

  render(createElement(VoiceSettingsPage));

  const trigger = await screen.findByTestId("voice-plugin-language");
  expect(trigger.getAttribute("aria-describedby")).toBe("voice-plugin-language-help");
  expect(document.getElementById("voice-plugin-language-help")?.textContent).toContain(
    "language you dictate",
  );
});

it("shows the selected engine explanation only with the Advanced selector", async () => {
  installFakeHost({
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });

  render(createElement(VoiceSettingsPage));
  const dictation = await screen.findByRole("region", { name: "Dictation" });
  expect(within(dictation).queryByText(/Browser speech first, then/)).toBeNull();

  fireEvent.click(screen.getByText("Advanced"));
  expect(screen.getAllByText(/Browser speech first, then/)).toHaveLength(1);
});
