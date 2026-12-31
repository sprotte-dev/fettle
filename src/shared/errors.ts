// Tells the log about errors in the window. Their text stays here, because it can quote an issue.
import { logWindowError, type WindowError } from "../backend";

/** The same error can come back with every sync or movement of the mouse. */
const SHORTEST_PAUSE = 60_000;
const latest = new Map<string, number>();

export function logError(part: WindowError["part"], thrown: unknown) {
  const error = describe(part, thrown);
  const key = JSON.stringify(error);
  const now = Date.now();
  if (now - (latest.get(key) ?? -Infinity) < SHORTEST_PAUSE) return;
  latest.set(key, now);
  // Nothing else can be done about it.
  logWindowError(error).catch(() => {});
}

/** Also those that no part of the window catches. */
export function logAllErrors() {
  window.addEventListener("error", ({ error }) => {
    // Without one, it is only a note of the browser, such as about the size of an element.
    if (error) logError("background", error);
  });
  window.addEventListener("unhandledrejection", ({ reason }) => logError("background", reason));
}

function describe(part: WindowError["part"], thrown: unknown): WindowError {
  // An error of the browser does not have to be an `Error`.
  const { name, message, stack } = Object(thrown) as Partial<Record<keyof Error, unknown>>;
  const react = /^Minified React error #(\d{1,4});/.exec(text(message));
  return {
    part,
    name: text(name),
    react: react && Number(react[1]),
    places: placesIn(text(stack)),
  };
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Lines of a stack end with the address of a file in `assets`, its line and its column. */
const placesIn = (stack: string): WindowError["places"] =>
  [...stack.matchAll(/\/(assets\/[\w-]+\.js):(\d{1,7}):(\d{1,7})\)?$/gm)].map(
    ([, file, line, column]) => [file, Number(line), Number(column)],
  );
