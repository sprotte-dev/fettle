// @ts-expect-error type error without @types/node package
import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";
import { branchName, fileSize, finder } from "./text";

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

test.each([
  ["Order more tea", "TEA-12-order-more-tea"],
  ["Größere Kännchen für Öl", "TEA-12-groessere-kaennchen-fuer-oel"],
  // The same letter can also be stored as two characters.
  ["U\u0308bung, ÜBUNG", "TEA-12-uebung-uebung"],
  ["Café crème, smørrebrød, Łódź", "TEA-12-cafe-creme-smorrebrod-lodz"],
  ["Don't drop Sam’s cup", "TEA-12-dont-drop-sams-cup"],
  ["  [Kitchen] ~fix^ v1.2: a..b @{c} \\d/e?*.lock ", "TEA-12-kitchen-fix-v1-2-a-b-c-d-e-lock"],
  ["Tea 🫖 time 🎉", "TEA-12-tea-time"],
  ["", "TEA-12"],
  ["🫖🎉", "TEA-12"],
  ["お茶を注文する", "TEA-12"],
  ["Заказать чай", "TEA-12"],
  // At most 50 characters follow the key, in whole words if possible.
  [`${"a".repeat(24)} ${"b".repeat(25)} c`, `TEA-12-${"a".repeat(24)}-${"b".repeat(25)}`],
  [`${"a".repeat(24)} ${"b".repeat(26)}`, `TEA-12-${"a".repeat(24)}`],
  ["a".repeat(300), `TEA-12-${"a".repeat(50)}`],
])("turns %j into a name that Git accepts for a branch", (summary, expected) => {
  const name = branchName({ key: "TEA-12", summary });
  expect(name).toBe(expected);
  // Fails when the name is not valid.
  execFileSync("git", ["check-ref-format", "--branch", name]);
});
