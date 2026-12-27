import { expect, it } from "vitest";
import { serverRelayAvailable } from "./engines/server-relay";
import { installFakeHost } from "./test-host";

it.each([
  [200, true, true],
  [200, false, false],
  [200, "false", false],
  [403, true, false],
  [503, true, false],
] as const)("checks transcription availability for %i and %s", async (status, configured, expected) => {
  const host = installFakeHost();
  host.fetchMock.mockResolvedValue(Response.json({ configured }, { status }));
  expect(await serverRelayAvailable()).toBe(expected);
  expect(host.fetchMock).toHaveBeenCalledWith("webhooks/transcribe?probe=1", expect.objectContaining({ method: "POST" }));
});
