import { expect, test } from "vitest";
import type { Issue } from "../backend";
import {
  extendTo,
  forgetHidden,
  noteChanges,
  NO_TICKS,
  partsOf,
  tickAll,
  tickTo,
  toggle,
  type Ticks,
} from "./ticks";

const LIST = [1, 2, 3, 4, 5].map((id) => ({ id: String(id), key: `DEMO-${id}` }) as Issue);
const [one, two, three, four, five] = LIST;

const ids = ({ issues }: Ticks) => [...issues.keys()].sort().join("");
const keys = (issues: Issue[]) => issues.map(({ id }) => id).join("");
const parts = (ticks: Ticks, all: Issue[], visible = all) => {
  const { active, away, hidden } = partsOf(ticks, all, visible);
  return { active: keys(active), away: keys(away), hidden: keys(hidden) };
};

test("a range starts at the last tick, or else at the focus, and can get shorter again", () => {
  const ticks = tickTo(toggle(NO_TICKS, two), LIST, four);
  expect(ids(ticks)).toBe("234");
  expect(ids(tickTo(ticks, LIST, one))).toBe("12");
  expect(ids(tickTo(NO_TICKS, LIST, five, three))).toBe("345");
});

test("steps with the keyboard extend the range and keep what was ticked before", () => {
  let ticks = toggle(NO_TICKS, one);
  ticks = extendTo(ticks, LIST, four, three);
  expect(ids(ticks)).toBe("134");
  ticks = extendTo(ticks, LIST, five, four);
  expect(ids(ticks)).toBe("1345");
  ticks = extendTo(ticks, LIST, four, five);
  expect(ids(ticks)).toBe("134");
  ticks = extendTo(extendTo(ticks, LIST, three, four), LIST, two, three);
  expect(ids(ticks)).toBe("123");
});

test("a range keeps what has left the list", () => {
  let ticks = extendTo(toggle(NO_TICKS, one), LIST, two, one);
  ticks = noteChanges(extendTo(ticks, LIST, three, two), ["2"]);
  const without = [one, three, four, five];
  expect(ids(extendTo(ticks, without, four, three))).toBe("1234");
});

test("hidden issues are left out of a change, and those in sight are not", () => {
  const ticks = tickAll(NO_TICKS, LIST);
  expect(parts(ticks, LIST, [two, four])).toEqual({ active: "24", away: "", hidden: "135" });
});

test("an issue stays when the user's own change takes it out, and not when someone else does", () => {
  const ticks = noteChanges(tickAll(NO_TICKS, [one, two, three]), ["1", "5"]);
  expect(parts(ticks, [three, four])).toEqual({ active: "31", away: "1", hidden: "" });
  // The change has hidden it in this list.
  expect(parts(ticks, LIST, [three])).toEqual({ active: "31", away: "1", hidden: "2" });
});

test("a new filter hides changed issues on purpose", () => {
  const ticks = noteChanges(tickAll(NO_TICKS, [one, two]), ["1", "2"]);
  const filtered = forgetHidden(ticks, [two, three], [three]);
  expect(parts(filtered, [two, three], [three])).toEqual({ active: "1", away: "1", hidden: "2" });
});
