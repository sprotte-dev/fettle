import { expect, test } from "vitest";
import { shortDate } from "./dates";

test("shortens dates depending on how long ago they are", () => {
  const now = new Date(2026, 11, 27, 18, 0);

  expect(shortDate(new Date(2026, 11, 27, 9, 5).toISOString(), now)).toBe("09:05");
  expect(shortDate(new Date(2026, 6, 1).toISOString(), now)).toBe("1 Jul");
  expect(shortDate(new Date(2025, 11, 31).toISOString(), now)).toBe("31 Dec 2025");
});
