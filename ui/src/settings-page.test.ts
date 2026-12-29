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

it("keeps mode switches, task switching preferences, and toolbar layout independent", async () => {
  const host = installFakeHost({
    ui: {
      Label: "label",
      Switch: ({ checked, onCheckedChange, ...props }: { checked: boolean; onCheckedChange(value: boolean): void }) =>
        createElement("button", { ...props, role: "switch", "aria-checked": checked, onClick: () => onCheckedChange(!checked) }),
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  const saved = () => host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`);
  render(createElement(VoiceSettingsPage));
  const device = await screen.findByRole("region", { name: "Device dictation" });
  const cloud = screen.getByRole("region", { name: "Cloud dictation" });
  const talk = screen.getByRole("region", { name: "Talk to agent" });
  expect(within(device).getByLabelText("Dictation engine")).toBeTruthy();
  expect(within(device).getByRole("button", { name: "Device dictation settings" }).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(within(cloud).getByLabelText("Enable Cloud dictation"));
  const live = within(cloud).getByRole("button", { name: "Live" });
  const recorded = within(cloud).getByRole("button", { name: "Recorded" });
  expect(live.getAttribute("aria-pressed")).toBe("true");
  expect(within(cloud).getByText("Words appear as you speak.")).toBeTruthy();
  expect(within(cloud).queryByText("Speak, then stop to get your draft.")).toBeNull();
  fireEvent.click(recorded);
  expect(recorded.getAttribute("aria-pressed")).toBe("true");
  expect(within(cloud).getByText("Speak, then stop to get your draft.")).toBeTruthy();
  expect(within(cloud).queryByText("Words appear as you speak.")).toBeNull();
  expect(saved()).toMatchObject({ cloudEngine: "recorded" });
  fireEvent.click(live);
  fireEvent.click(within(cloud).getByLabelText("Keep listening when I switch tasks"));
  fireEvent.click(screen.getByRole("button", { name: "Combined menu" }));
  expect(saved()).toMatchObject({
    toolbar: "combined", cloudEnabled: true, cloudFollowsTasks: false,
    deviceEnabled: true, deviceFollowsTasks: true, agentEnabled: true, agentFollowsTasks: true,
  });
  fireEvent.click(within(talk).getByRole("button", { name: "Talk to agent settings" }));
  expect(within(talk).getByLabelText("Voice").textContent).toBe("marin");
  fireEvent.click(within(talk).getByRole("button", { name: "GPT-Realtime-2.1" }));
  fireEvent.click(within(talk).getByLabelText("Spoken replies"));
  expect(saved()).toMatchObject({ realtimeModel: "gpt-realtime-2.1", spokenReplies: false });
  expect(within(talk).queryByLabelText("Voice")).toBeNull();
  const tools = within(talk).getByText("Available voice tools").closest("details");
  expect(tools?.open).toBe(false);
  expect(tools?.querySelectorAll("dt")).toHaveLength(5);
  expect(within(cloud).getByText("Costs and examples").closest("details")?.open).toBe(false);
});

it("hides shortcut settings on touch without changing the stored desktop mode", async () => {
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
    cloudEnabled: true,
    cloudMode: "hold",
  });

  render(createElement(VoiceSettingsPage));

  const cloud = await screen.findByRole("region", { name: "Cloud dictation" });
  expect(await within(cloud).findByText("Send when I stop")).toBeTruthy();
  expect(within(cloud).getByText("Stop after silence")).toBeTruthy();
  expect(screen.queryByText("Shortcut behaviour")).toBeNull();
  expect(screen.queryByText("Keyboard shortcut")).toBeNull();
  expect(host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`)).toMatchObject({
    cloudMode: "hold",
  });
});

it("gives every mode its own shortcut, hold setting and send setting", async () => {
  const host = installFakeHost({
    store: {
      getState: () => ({ userSettings: { keyboardShortcuts: {
        "plugin:kandev-plugin-voice:cloud-dictation": { key: "j", modifiers: { ctrlOrCmd: true, alt: true } },
        "plugin:kandev-plugin-voice:talk-to-agent": { key: "" },
      } } }),
      subscribe: () => () => {},
    } as never,
    ui: {
      Label: "label",
      Switch: ({ checked, onCheckedChange, ...props }: { checked: boolean; onCheckedChange(value: boolean): void }) =>
        createElement("button", { ...props, role: "switch", "aria-checked": checked, onClick: () => onCheckedChange(!checked) }),
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  const saved = () => host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`);
  render(createElement(VoiceSettingsPage));
  const cloud = await screen.findByRole("region", { name: "Cloud dictation" });
  fireEvent.click(within(cloud).getByLabelText("Enable Cloud dictation"));
  expect(within(cloud).getByText("Ctrl+Alt+J")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Device dictation" })).getAllByText("Ctrl+Shift+M").length).toBeGreaterThan(0);
  expect(within(screen.getByRole("region", { name: "Talk to agent" })).getAllByText("Not set").length).toBeGreaterThan(0);
  expect(within(cloud).getByText("Stop after silence")).toBeTruthy();
  fireEvent.click(within(cloud).getByRole("button", { name: "Hold to talk" }));
  expect(within(cloud).queryByText("Stop after silence")).toBeNull();
  const send = within(cloud).getByRole("switch", { name: "Send on release" });
  expect(send.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(send);
  expect(saved()).toMatchObject({ cloudMode: "hold", cloudAutoSend: true, deviceMode: "toggle", deviceAutoSend: false, agentMode: "toggle" });
});

it("edits vocabulary, languages and the send phrase", async () => {
  const host = installFakeHost({
    ui: {
      Label: "label", Switch: () => null,
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  host.storage.values.set(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`, { ...DEFAULT_SETTINGS, cloudEnabled: true });
  const saved = () => host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`);
  render(createElement(VoiceSettingsPage));

  const words = await screen.findByLabelText("Vocabulary");
  fireEvent.change(words, { target: { value: "Postgres, QA , E2E" } });
  fireEvent.keyDown(words, { key: "Enter" });
  expect(saved()).toMatchObject({ vocabulary: ["Kandev", "QA", "PR", "CI", "Postgres", "E2E"] });
  fireEvent.click(screen.getByRole("button", { name: "Remove Kandev" }));
  expect(saved()).toMatchObject({ vocabulary: ["QA", "PR", "CI", "Postgres", "E2E"] });

  fireEvent.change(await screen.findByLabelText("Languages"), { target: { value: "pt" } });
  expect(saved()).toMatchObject({ cloudLanguages: ["pt"] });

  const phrase = screen.getByLabelText("Send phrase");
  fireEvent.change(phrase, { target: { value: "send" } });
  fireEvent.blur(phrase);
  expect(screen.getByRole("alert").textContent).toContain("at least two words");
  expect(saved()).toMatchObject({ sendPhrase: "" });
  fireEvent.change(phrase, { target: { value: "ship it" } });
  fireEvent.keyDown(phrase, { key: "Enter" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(saved()).toMatchObject({ sendPhrase: "ship it" });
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

  const link = await screen.findByTestId("voice-shortcut-device-link");
  expect(link.getAttribute("href")).toBe("#plugin-shortcut-toggle");
  expect(link.textContent).toBe("Change");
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

it("shows engine help inline", async () => {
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
    fireEvent.click(await screen.findByRole("button", {name: "Talk to agent settings"}));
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
  fireEvent.click(screen.getByRole("button", {name: "Talk to agent settings"}));
  const setup = screen.getByText("OpenAI API key").closest("details")!;
  setup.open = true;
  expect(ref).toHaveBeenCalledWith(screen.getByTestId("voice-installation-form"));
  expect(screen.getByRole("link", {name: /Create an API key/}).getAttribute("href")).toBe("https://platform.openai.com/api-keys");
  expect(screen.getByRole("button", {name: "Test connection"}).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/Save your changes before testing/)).toBeTruthy();
  view.rerender(page(false));
  expect(ref.mock.calls.at(-1)?.[0]).toBeNull();
  expect(screen.queryByTestId("voice-installation-form")).toBeNull();
  expect(screen.queryByText("OpenAI API key")).toBeNull();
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
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  await waitFor(() => expect(host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`)).toMatchObject({trackCosts:false}));
});

it("places Kandev's shortcut recorder in each mode and lets dictation stay connected", async () => {
  const host = installFakeHost({
    ui: {
      Label: "label", Switch: ({ id, checked, onCheckedChange }: { id: string; checked: boolean; onCheckedChange(value: boolean): void }) =>
        createElement("button", { id, role: "switch", "aria-checked": checked, onClick: () => onCheckedChange(!checked) }),
      Select, SelectContent: Fragment, SelectItem: Option, SelectTrigger: "button",
      SelectValue: () => useContext(SelectContext).value,
      Alert: "div", AlertDescription: "p",
    },
  });
  host.storage.values.set(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`, { ...DEFAULT_SETTINGS, cloudEnabled: true });
  const refs: Record<string, ReturnType<typeof vi.fn<(node: HTMLDivElement | null) => void>>> = {
    "toggle-dictation": vi.fn(), "cloud-dictation": vi.fn(), "talk-to-agent": vi.fn(),
  };
  render(createElement(VoiceSettingsPage as (props: VoiceSettingsPageProps) => ReactElement, {
    slotProps: {
      pluginId: "kandev-plugin-voice", status: "active", isAdministrator: false,
      shortcutLink: () => ({ href: "#", onClick() {} }),
      shortcutEditor: (id: string) => ({ ref: refs[id]! }),
    },
  }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Cloud dictation settings" }).hasAttribute("disabled")).toBe(false));
  for (const mode of ["Device dictation", "Cloud dictation", "Talk to agent"]) {
    fireEvent.click(await screen.findByRole("button", { name: `${mode} settings` }));
  }
  for (const [mode, id] of [["device", "toggle-dictation"], ["cloud", "cloud-dictation"], ["agent", "talk-to-agent"]] as const) {
    expect(refs[id]).toHaveBeenLastCalledWith(screen.getByTestId(`voice-shortcut-${mode}-editor`));
    expect(screen.queryByTestId(`voice-shortcut-${mode}-link`)).toBeNull();
  }
  expect(screen.getByText(/Kandev, new line/)).toBeTruthy();
  const saved = () => host.storage.values.get(`instance/${SETTINGS_SCOPE_ID}/${SETTINGS_KEY}`);
  for (const [name, value] of [["1 minute", "1m"], ["5 minutes", "5m"], ["30 minutes", "30m"]]) {
    fireEvent.click(screen.getByRole("button", { name: `${name} after use` }));
    await waitFor(() => expect(saved()).toMatchObject({ cloudKeepReady: value }));
  }
  fireEvent.click(screen.getByLabelText("Keep connection ready"));
  await waitFor(() => expect(saved()).toMatchObject({ cloudStayConnected: false, cloudKeepReady: "30m" }));
  expect(screen.queryByRole("button", { name: "30 minutes after use" })).toBeNull();
});
