import {
  createContext,
  createElement,
  Fragment,
  useContext,
  type ReactElement,
  type ReactNode,
} from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
  vi.unstubAllGlobals();
  resetSettingsStore();
  resetRelayProbe();
});

it("keeps dictation visible and groups the voice and Realtime model inside a disclosure", async () => {
  const host = installFakeHost({
    ui: {
      Label: "label",
      Switch: ({ id, checked, onCheckedChange }: { id: string; checked: boolean; onCheckedChange(value: boolean): void }) =>
        createElement("button", { id, role: "switch", "aria-checked": checked, onClick: () => onCheckedChange(!checked) }),
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  render(createElement(VoiceSettingsPage));
  const dictation = await screen.findByRole("region", { name: "Dictation" });
  expect(within(dictation).getByLabelText("Language")).toBeTruthy();
  expect(within(dictation).getByLabelText("Dictation engine")).toBeTruthy();
  fireEvent.click(within(dictation).getByLabelText("Show dictation button"));
  await waitFor(() => expect(
    host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`),
  ).toMatchObject({ showDictationButton: false, enabled: true }));
  const conversations = screen.getByText("Voice conversations");
  expect(conversations.closest("details")?.open).toBe(false);
  fireEvent.click(conversations);
  const liveVoice = screen.getByRole("region", { name: "OpenAI" });
  expect(within(liveVoice).getByLabelText("Voice").textContent).toBe("marin");
  expect(within(liveVoice).getByLabelText("OpenAI Realtime model").textContent).toBe("default");
  fireEvent.click(within(liveVoice).getByRole("button", { name: "GPT-Realtime-2.1" }));
  await waitFor(() => expect(
    host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`),
  ).toMatchObject({ realtimeModel: "gpt-realtime-2.1", engine: "auto" }));
  expect(within(liveVoice).getByLabelText("End call after silence").textContent).toBe("45s");
  fireEvent.click(within(liveVoice).getByRole("button", { name: "30 minutes" }));
  await waitFor(() => expect(
    host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`),
  ).toMatchObject({ idleTimeout: "30m" }));
  fireEvent.click(within(liveVoice).getByLabelText("Spoken replies"));
  await waitFor(() => expect(
    host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`),
  ).toMatchObject({ spokenReplies: false, coordinatorVoice: "marin" }));
  expect(within(liveVoice).queryByLabelText("Voice")).toBeNull();
  fireEvent.click(within(liveVoice).getByLabelText("Draft before sending"));
  await waitFor(() => expect(
    host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`),
  ).toMatchObject({ draftBeforeSending: true }));
  expect(within(liveVoice).queryByLabelText("Spoken replies")).toBeNull();
  expect(within(liveVoice).queryByLabelText("OpenAI Realtime model")).toBeNull();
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
  ["configured", true],
  ["unconfigured", false],
  ["pending", null],
] as const)("keeps Realtime guidance neutral when transcription is %s", async (_label, configured) => {
  const host = installFakeHost({
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  if (configured === null) {
    host.fetchMock.mockReturnValue(new Promise(() => undefined));
  } else {
    host.fetchMock.mockResolvedValue(Response.json({ configured }));
  }

  render(createElement(VoiceSettingsPage));

  const realtime = await screen.findByTestId("voice-plugin-realtime-provider");
  expect(realtime.textContent).toContain("Installation settings below");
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

it("shows engine help inline and keeps recording preferences collapsed", async () => {
  installFakeHost({
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  render(createElement(VoiceSettingsPage));
  expect(await screen.findByText(/Uses the first available engine/)).toBeTruthy();
  expect(screen.getByText("Recording and shortcuts").closest("details")?.open).toBe(false);
  expect(screen.queryByText(/Ask an administrator/)).toBeNull();
});

it("checks Realtime signaling only on request without asking for microphone access", async () => {
  const close = vi.fn();
  const offer = vi.fn(async () => ({sdp: "v=0\r\n"}));
  vi.stubGlobal("RTCPeerConnection", class {
    createOffer = offer;
    addTransceiver = vi.fn();
    createDataChannel = vi.fn();
    close = close;
  });
  const host = installFakeHost({
    context: { getActiveWorkspaceId: () => "workspace", getWorkspaceIds: () => [] },
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  host.api.invokeAction = vi.fn().mockResolvedValueOnce({status: "untested"}).mockResolvedValue({status: "ready"});
  try {
    render(createElement(VoiceSettingsPage));
    fireEvent.click(screen.getByText("Voice conversations"));
    const button = await screen.findByRole("button", {name: "Test connection"});
    expect(offer).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(await screen.findByText(/Connected. Talk to agent is available/)).toBeTruthy();
    expect(host.api.invokeAction).toHaveBeenLastCalledWith("voice.provider", {
      workspaceId: "workspace", body: {sdp: "v=0\r\n", model: undefined},
    });
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("mounts the host installation form only for admins and waits for Save before testing", async () => {
  installFakeHost({
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  const ref = vi.fn();
  const slotProps = {
    pluginId: "kandev-plugin-voice", status: "active" as const, isAdministrator: true,
    shortcutLink: () => null, installationForm: {ref, dirty: true, savedRevision: 0},
  };
  const page = (admin: boolean) => createElement(
    VoiceSettingsPage as (props: VoiceSettingsPageProps) => ReactElement,
    {slotProps: {...slotProps, isAdministrator: admin}},
  );
  const view = render(page(true));
  fireEvent.click(screen.getByText("Voice conversations"));
  expect(ref).toHaveBeenCalledWith(screen.getByTestId("voice-installation-form"));
  expect(screen.getByRole("link", {name: /Create an API key/}).getAttribute("href")).toBe("https://platform.openai.com/api-keys");
  expect(screen.getByRole("button", {name: "Test connection"}).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/Save your changes before testing/)).toBeTruthy();
  view.rerender(page(false));
  expect(ref.mock.calls.at(-1)?.[0]).toBeNull();
  expect(screen.queryByTestId("voice-installation-form")).toBeNull();
  expect(screen.queryByText("Test connection")).toBeNull();
});


it("opts into usage storage and shows personal estimates only on a supporting host", async () => {
  const host = installFakeHost({
    ui: {
      Label: "label",
      Switch: ({ id, checked, onCheckedChange }: { id: string; checked: boolean; onCheckedChange(value: boolean): void }) =>
        createElement("button", { id, role: "switch", "aria-checked": checked, onClick: () => onCheckedChange(!checked) }),
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  Object.assign(host.api, { supportsCostEstimates: true });
  host.fetchMock.mockImplementation(async (path:string) => new Response(JSON.stringify(
    path.startsWith("cost-estimates") ? [{ model:"gpt-live-transcribe", nanoUsd:17000000, events:1, unpriced:0, durationMs:60000 }] : {}
  )));
  render(createElement(VoiceSettingsPage));
  fireEvent.click(await screen.findByText("Usage and costs"));
  expect(await screen.findByText("1.00 min")).toBeTruthy();
  expect(screen.getByText("Estimated · $0.017")).toBeTruthy();
  const toggle = screen.getByLabelText("Track my voice usage");
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  await waitFor(() => expect(host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`)).toMatchObject({trackCosts:true}));
});
