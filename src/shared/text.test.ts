import { expect, test } from "vitest";
import { fileSize, finder } from "./text";

test("finds texts with every word, in any order and case", () => {
  const matches = finder("TEA  tins");
  expect(matches("Label the tins for tea")).toBe(true);
  expect(matches("Label the tea")).toBe(false);
});

test.each([
  [0, "0 bytes"],
  [999, "999 bytes"],
  [1000, "1 kB"],
  [240_400, "240 kB"],
  // Rounding must not show "1000 kB".
  [999_499, "999 kB"],
  [999_500, "1.0 MB"],
  [9_940_000, "9.9 MB"],
  [12_300_000, "12 MB"],
  [2_500_000_000, "2.5 GB"],
  [5_000_000_000_000, "5000 GB"],
])("shows %i bytes as %s", (bytes, shown) => {
  expect(fileSize(bytes)).toBe(shown);
});
