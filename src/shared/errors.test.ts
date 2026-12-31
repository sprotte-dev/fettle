// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { logWindowError } from "../backend";
import { logAllErrors, logError } from "./errors";

vi.mock("../backend", () => ({ logWindowError: vi.fn(async () => {}) }));

const sent = () => vi.mocked(logWindowError).mock.lastCall?.[0];

let now = 0;
beforeEach(() => {
  now += 120_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.mocked(logWindowError).mockClear();
});

function thrown(name: string, message: string, stack: string) {
  return Object.assign(new Error(message), { name, stack });
}

test("sends only what the code itself says about an error", () => {
  const webKit = `render@tauri://localhost/assets/index-Ab_1.js:12:3456
tauri://localhost/assets/Editor-x.js:1:20
@user-script:7:8
order@https://example.com/tea.js:1:2`;
  logError("list", thrown("TypeError", "null is not 'Order tea'", webKit));
  expect(sent()).toEqual({
    part: "list",
    name: "TypeError",
    react: null,
    places: [
      ["assets/index-Ab_1.js", 12, 3456],
      ["assets/Editor-x.js", 1, 20],
    ],
  });

  // Chromium repeats the message at the beginning.
  const chromium = `Error: Order tea at 10:30:12
    at render (http://tauri.localhost/assets/index-Ab_1.js:12:3456)
    at C:\\Users\\me\\tea.js:1:2`;
  logError("window", thrown("Error", "Minified React error #310; visit https://a.b", chromium));
  expect(sent()).toEqual({
    part: "window",
    name: "Error",
    react: 310,
    places: [["assets/index-Ab_1.js", 12, 3456]],
  });
});

test("takes everything that can be thrown", () => {
  const nothing = { part: "issue", name: "", react: null, places: [] };
  for (const error of ["Order tea", undefined, null, 7, { message: Object.create(null) }]) {
    now += 60_000;
    logError("issue", error);
    expect(logWindowError).toHaveBeenLastCalledWith(nothing);
  }
  expect(logWindowError).toHaveBeenCalledTimes(5);
});

test("notices what nothing else catches, once a minute", () => {
  logAllErrors();
  const fail = (error?: Error) => window.dispatchEvent(new ErrorEvent("error", { error }));
  fail(new RangeError("Order tea"));
  fail(new RangeError("Order tea"));
  fail();
  expect(logWindowError).toHaveBeenCalledOnce();
  expect(sent()).toMatchObject({ part: "background", name: "RangeError" });

  now += 60_000;
  fail(new RangeError("Order tea"));
  expect(logWindowError).toHaveBeenCalledTimes(2);

  const reason = "Order tea could not be saved";
  window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason }));
  expect(logWindowError).toHaveBeenCalledTimes(3);
  expect(sent()?.name).toBe("");
});
