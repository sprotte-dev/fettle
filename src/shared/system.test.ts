import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** As the web view of each system calls itself. */
const AGENTS = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Edg/140",
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Safari/605.1.15",
};

async function on(system: keyof typeof AGENTS) {
  vi.resetModules();
  vi.stubGlobal("navigator", { userAgent: AGENTS[system] });
  return { ...(await import("./system")), ...(await import("./keys")) };
}

test("every system has its own names and keys", async () => {
  const mac = await on("mac");
  expect([mac.SYSTEM, mac.COMPUTER, mac.keyLabel("mod+k")]).toEqual(["mac", "this Mac", "⌘K"]);
  const windows = await on("windows");
  expect([windows.SYSTEM, windows.COMPUTER, windows.keyLabel("mod+k")]).toEqual([
    "windows",
    "this PC",
    "Ctrl+K",
  ]);
  const linux = await on("linux");
  expect([linux.SYSTEM, linux.COMPUTER, linux.keyLabel("mod+k")]).toEqual([
    "linux",
    "this computer",
    "Ctrl+K",
  ]);
});

test("Ctrl is the modifier on Linux", async () => {
  const { matchesKey } = await on("linux");
  const press = (keys: object) => ({
    key: "k",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...keys,
  });
  expect(matchesKey(press({ ctrlKey: true }), "mod+k")).toBe(true);
  expect(matchesKey(press({ metaKey: true }), "mod+k")).toBe(false);
});
