import { beforeEach, expect, it } from "vitest";
import { mayBecomeCommand, parseCommand, validSendPhrase } from "./commands";
import { resetSettingsStore, updateSettings } from "./settings";
import { installFakeHost } from "./test-host";

beforeEach(() => {
  resetSettingsStore();
  installFakeHost();
});

it.each([
  "Kandev, send.", "Can dev send", "Can Dev, send!", "Kan dev send message", "Candev send",
  "Kandev envia", "Kandev, envía.", "can dev enviar",
])("sends on %s", (text) => expect(parseCommand(text)).toBe("send"));

it.each([
  "Can dev send this tomorrow", "Ask Kandev to send", "Can devs send", "send", "Kandev", "We can dev send", "",
])("does not send on %s", (text) => expect(parseCommand(text)).toBeUndefined());

it("adds the personal send phrase and ignores one that is too short", async () => {
  expect(parseCommand("ship it")).toBeUndefined();
  await updateSettings({ sendPhrase: "Ship it" });
  expect(parseCommand("Ship it!")).toBe("send");
  expect(parseCommand("Kandev, send")).toBe("send");
  await updateSettings({ sendPhrase: "send" });
  expect(parseCommand("Send.")).toBeUndefined();
  expect(validSendPhrase("send")).toBe(false);
});

it("stops listening on command unless other commands are off", async () => {
  expect(parseCommand("Can dev, stop listening.")).toBe("stop");
  await updateSettings({ voiceCommands: false });
  expect(parseCommand("Kandev, stop listening")).toBeUndefined();
  expect(parseCommand("Kandev, send")).toBe("send");
});

it("holds back streamed words only while they can still be a command", () => {
  for (const text of ["Can", "Can d", "Can dev se", "Kandev, stop lis"]) expect(mayBecomeCommand(text)).toBe(true);
  for (const text of ["Can we", "Can dev tools", "Review"]) expect(mayBecomeCommand(text)).toBe(false);
});

it("offers draft commands only where Kandev can carry them out", () => {
  const composer = {
    insertLineBreak: () => ({ status: "inserted" as const }),
    undo: () => ({ status: "undone" as const }),
    clear: () => ({ status: "cleared" as const }),
  };
  expect(parseCommand("Can dev, new line.", composer)).toBe("newline");
  expect(parseCommand("Kandev, undo that", composer)).toBe("undo");
  expect(parseCommand("Kandev, limpar", composer)).toBe("clear");
  expect(parseCommand("Kandev, clear the cache", composer)).toBeUndefined();
  expect(parseCommand("Kandev, new line")).toBeUndefined();
});
