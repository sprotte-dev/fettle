import type { ReactNode } from "react";

/** Strings with a colon behind them are names. The last one can be cut off. */
const PARTS =
  /("[^"\\\n]*(?:\\.[^"\\\n]*)*"?)(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b/g;

/** Colors JSON, also when it is not complete or not quite right. */
export function colorJson(text: string) {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(PARTS)) {
    const [whole, quoted, colon] = match;
    const part = quoted ?? whole;
    const kind = colon ? "name" : quoted ? "string" : /\d/.test(whole) ? "number" : "word";
    parts.push(
      text.slice(end, match.index),
      <span key={match.index} className={kind}>
        {part}
      </span>,
    );
    end = match.index + part.length;
  }
  return [...parts, text.slice(end)];
}
