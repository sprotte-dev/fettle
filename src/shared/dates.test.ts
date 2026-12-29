import { expect, test } from "vitest";
import { longDay, moveDay, parseDay, shortDate } from "./dates";

test("shortens dates depending on how long ago they are", () => {
  const now = new Date(2026, 11, 27, 18, 0);

  expect(shortDate(new Date(2026, 11, 27, 9, 5).toISOString(), now)).toBe("09:05");
  expect(shortDate(new Date(2026, 6, 1).toISOString(), now)).toBe("1 Jul");
  expect(shortDate(new Date(2025, 11, 31).toISOString(), now)).toBe("31 Dec 2025");
});

test("understands days as people type them", () => {
  // A Monday.
  const parse = (text: string) => parseDay(text, new Date("2026-12-28T15:00"));

  expect(parse("today")).toBe("2026-12-28");
  expect(parse("Tom")).toBe("2026-12-29");
  expect(parse("fri")).toBe("2027-01-01");
  expect(parse("monday")).toBe("2027-01-04");
  expect(parse("next week")).toBe("2027-01-04");
  expect(parse("in 2 weeks")).toBe("2027-01-11");
  expect(parse("3d")).toBe("2026-12-31");
  expect(parse("in 2 months")).toBe("2027-02-28");
  expect(parse("2m")).toBe("2027-02-28");
  expect(parse("2 may")).toBe("2027-05-02");
  expect(parse("2 deeks")).toBeUndefined();
  expect(parse("31.1.")).toBe("2027-01-31");
  expect(parse("31/12")).toBe("2026-12-31");
  expect(parse("5.3.27")).toBe("2027-03-05");
  expect(parse("2027-02-05")).toBe("2027-02-05");
  expect(parse("3 march")).toBe("2027-03-03");
  expect(parse("Jan 31, 2028")).toBe("2028-01-31");
  expect(parse("29 feb")).toBe("2028-02-29");
  expect(parse("none")).toBeNull();
  for (const unclear of ["", "x", "31 feb", "32.1.", "2027-13-01", "soon", "3 ma"]) {
    expect(parse(unclear)).toBeUndefined();
  }
});

test("keeps every digit of the year, including at the edges of a calendar", () => {
  expect(parseDay("0010-05-01")).toBe("0010-05-01");
  expect(parseDay("0000-01-01")).toBeUndefined();
  expect(longDay(moveDay("9999-12-31", { days: 1 }))).toContain("10000");
});

test("stays in a shorter month", () => {
  expect(moveDay("2027-01-31", { months: 1 })).toBe("2027-02-28");
  expect(moveDay("2027-01-31", { months: -2 })).toBe("2026-11-30");
  expect(moveDay("2026-12-31", { days: 1 })).toBe("2027-01-01");
});
