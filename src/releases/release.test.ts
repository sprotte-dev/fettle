// @vitest-environment jsdom
import { expect, test } from "vitest";
import { makeRelease } from "../testing";
import { dateText, inOrder, isLate } from "./release";

const NOW = new Date(2026, 11, 30, 12);
const on = (name: string, date: string | null) => ({ ...makeRelease(name), date });
const names = (releases: { name: string }[]) => releases.map(({ name }) => name);

test("shows the next release first, but the latest one of those that are out", () => {
  const releases = [
    on("Someday", null),
    on("March", "2027-03-01"),
    on("January", "2027-01-15"),
    on("Later", null),
  ];
  expect(names(inOrder(releases, "unreleased"))).toEqual(["January", "March", "Someday", "Later"]);
  const released = releases.map((release) => ({ ...release, isReleased: true }));
  expect(names(inOrder(released, "released"))).toEqual(["March", "January", "Later", "Someday"]);
  expect(inOrder(released, "unreleased")).toEqual([]);
});

test("is late from the day after the planned one until the release", () => {
  expect(isLate(on("Today", "2026-12-30"), NOW)).toBe(false);
  const late = on("Yesterday", "2026-12-29");
  expect(isLate(late, NOW)).toBe(true);
  expect(dateText(late, NOW)).toMatch(/^Was planned for /);
  const released = { ...late, isReleased: true };
  expect(isLate(released, NOW)).toBe(false);
  expect(dateText(released, NOW)).toBe("29 Dec");
});
