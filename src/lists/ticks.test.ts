import { expect, test } from "vitest";
import type { Issue } from "../backend";
import {
  extendTo,
  forgetGone,
  forgetHidden,
  endChange,
  NO_TICKS,
  partsOf,
  settle,
  startChange,
  tickAll,
  tickTo,
  toggle,
  undoChange,
  type Ticks,
} from "./ticks";

const LIST = [1, 2, 3, 4, 5].map((id) => ({ id: String(id), key: `DEMO-${id}` }) as Issue);
const [one, two, three, four, five] = LIST;

const ids = ({ issues }: Ticks) => [...issues.keys()].sort().join("");
const keys = (issues: Issue[]) => issues.map(({ id }) => id).join("");
const parts = (ticks: Ticks, all: Issue[], visible = all, leavesLate = false) => {
  const { active, away, hidden } = partsOf(ticks, { all, visible, leavesLate });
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
  ticks = startChange(extendTo(ticks, LIST, three, two), ["2"]);
  const without = [one, three, four, five];
  expect(ids(extendTo(ticks, without, four, three))).toBe("1234");
});

test("hidden issues are left out of a change, and those in sight are not", () => {
  const ticks = tickAll(NO_TICKS, LIST);
  expect(parts(ticks, LIST, [two, four])).toEqual({ active: "24", away: "", hidden: "135" });
});

test("an issue stays when the user's own change takes it out, and not when someone else does", () => {
  const ticks = startChange(tickAll(NO_TICKS, [one, two, three]), ["1", "5"]);
  expect(parts(ticks, [three, four])).toEqual({ active: "31", away: "1", hidden: "" });
  // The change has hidden it in this list.
  expect(parts(ticks, LIST, [three])).toEqual({ active: "31", away: "1", hidden: "2" });
});

test("a new filter hides changed issues on purpose", () => {
  const ticks = startChange(tickAll(NO_TICKS, [one, two]), ["1", "2"]);
  const filtered = forgetHidden(ticks, [two, three], [three]);
  expect(parts(filtered, [two, three], [three])).toEqual({ active: "1", away: "1", hidden: "2" });
});

test("what is still in sight after the user's change is only hidden by someone else", () => {
  const before = tickAll(NO_TICKS, [one, two]);
  const saving = startChange(before, ["1", "2"]);
  // Saved, and the first one has left.
  const ticks = settle(endChange(saving, ["1", "2"]), [two, three], [two, three]);
  expect(parts(ticks, [two, three])).toEqual({ active: "21", away: "1", hidden: "" });
  expect(parts(ticks, [two, three], [three])).toEqual({ active: "1", away: "1", hidden: "2" });
  expect(parts(ticks, [three])).toEqual({ active: "1", away: "1", hidden: "" });
  // Only the next sync takes it out of a filter from Jira.
  expect(parts(ticks, [three], [three], true)).toEqual({ active: "12", away: "12", hidden: "" });

  expect(parts(undoChange(saving, ["1", "2"], before), [three])).toEqual({
    active: "",
    away: "",
    hidden: "",
  });
});

test("an issue that someone else has removed is not ticked when it comes back", () => {
  const ticks = tickTo(toggle(tickAll(NO_TICKS, [one, two]), three), LIST, four);
  expect(forgetGone(ticks, LIST, false)).toBe(ticks);
  // The user's own change has taken out the first one.
  const left = forgetGone(startChange(ticks, ["1"]), [three, four, five], false);
  expect(ids(left)).toBe("134");
  expect(ids(extendTo(left, LIST, five, four))).toBe("1345");
  // The next range does not start at an issue that was gone.
  const gone = forgetGone(toggle(NO_TICKS, one), [four, five], false);
  expect(ids(tickTo(gone, LIST, five, four))).toBe("45");
});

test("an issue that Jira gives back is hidden if a new filter hides it", () => {
  const saved = endChange(startChange(tickAll(NO_TICKS, [one, two]), ["1"]), ["1"]);
  const left = settle(saved, [two, three], [two, three]);
  expect(parts(left, [two, three])).toEqual({ active: "21", away: "1", hidden: "" });
  const filtered = forgetHidden(left, [two, three], [two]);
  const back = settle(filtered, [one, two, three], [two]);
  expect(parts(back, [one, two, three], [two])).toEqual({ active: "2", away: "", hidden: "1" });
});

test("a range that gets shorter forgets the changes of what it leaves out", () => {
  const ticks = startChange(tickTo(toggle(NO_TICKS, one), LIST, three), ["2", "3"]);
  expect([...tickTo(ticks, LIST, two).changed.keys()]).toEqual(["2"]);
});

test("an issue that the user hides while its change is saved stays hidden", () => {
  const saving = startChange(tickAll(NO_TICKS, [one, two]), ["1", "2"]);
  const ticks = endChange(forgetHidden(saving, LIST, [two]), ["1", "2"]);
  expect(parts(ticks, LIST, [two])).toEqual({ active: "2", away: "", hidden: "1" });
  // Nor does a failed one bring back what an earlier change had done.
  const again = startChange(endChange(saving, ["1", "2"]), ["1", "2"]);
  const failed = undoChange(forgetHidden(again, LIST, [two]), ["1", "2"], endChange(saving, ["1"]));
  expect(parts(failed, LIST, [two])).toEqual({ active: "2", away: "", hidden: "1" });
});
