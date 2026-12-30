// @vitest-environment jsdom
// The assertions start before the timers advance and are awaited afterwards.
// oxlint-disable vitest/valid-expect
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import { measure, scrollDuringSync } from "./measure";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("react-dom/client", () => ({ createRoot: () => ({ render() {} }) }));
vi.mock("./shell/App", () => ({ App: () => null }));
vi.mock("./setup/appearance", () => ({ applyAppearance() {} }));

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("VITE_MEASURE=0 leaves the measurement backend alone", async () => {
  vi.stubEnv("VITE_MEASURE", "0");
  await import("./main");
  await vi.dynamicImportSettled();
  expect(invoke).not.toHaveBeenCalled();
});

test("a normal backend never receives synthetic input", async () => {
  document.body.innerHTML = '<div aria-selected="true"></div>';
  const frame = vi.fn();
  vi.stubGlobal("requestAnimationFrame", frame);
  vi.mocked(invoke).mockRejectedValueOnce("Unknown command").mockResolvedValueOnce(false);
  await measure();
  await measure();
  expect(vi.mocked(invoke).mock.calls).toEqual([["measure_mode"], ["measure_mode"]]);
  expect(frame).not.toHaveBeenCalled();
});

test("a selector timeout reports a failed run even when painting stops", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.mocked(invoke).mockResolvedValueOnce(true);
  const done = measure();
  await vi.advanceTimersByTimeAsync(30_000);
  await done;
  expect(invoke).toHaveBeenLastCalledWith("report", {
    failed: true,
    results: expect.stringContaining("This never happened"),
  });
});

test("scrolling receives worker failures without waiting for another paint", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.mocked(invoke).mockRejectedValueOnce("Cannot write the database");
  await expect(scrollDuringSync()).rejects.toBe("Cannot write the database");
});

test("the sync deadline also covers a stalled worker and suspended painting", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.mocked(invoke).mockReturnValueOnce(new Promise(() => {}));
  const done = expect(scrollDuringSync()).rejects.toThrow("This never happened");
  await vi.advanceTimersByTimeAsync(120_000);
  await done;
});

test("a completed sync cannot supply idle frames as scrolling measurements", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div class="list"><span class="summary">Round 10 times</span></div>';
  vi.mocked(invoke).mockResolvedValueOnce(undefined);
  const done = expect(scrollDuringSync()).rejects.toThrow("before the first scroll frame");
  await vi.advanceTimersByTimeAsync(32);
  await done;
  expect(vi.getTimerCount()).toBe(0);
});

test("scrolling samples frames while the worker is still running", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div class="list"><span class="summary">Round 9 times</span></div>';
  vi.mocked(invoke).mockReturnValueOnce(new Promise<void>((resolve) => setTimeout(resolve, 80)));
  const done = scrollDuringSync();
  await vi.advanceTimersByTimeAsync(32);
  expect(document.querySelector(".list")!.scrollTop).toBeGreaterThan(0);
  document.querySelector(".summary")!.textContent = "Round 10 times";
  await vi.advanceTimersByTimeAsync(64);
  expect(await done).toEqual([16, 16]);
  expect(vi.getTimerCount()).toBe(0);
});

test("a missed final update stops scrolling at the deadline", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div class="list"><span class="summary">9 times</span></div>';
  vi.mocked(invoke).mockResolvedValueOnce(undefined);
  const list = document.querySelector(".list")!;
  const done = expect(scrollDuringSync()).rejects.toThrow("This never happened");
  await vi.advanceTimersByTimeAsync(32);
  expect(list.scrollTop).toBeGreaterThan(0);
  await vi.advanceTimersByTimeAsync(120_000);
  await done;
  expect(vi.getTimerCount()).toBe(0);
});
