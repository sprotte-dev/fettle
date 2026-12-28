import { expect, test } from "vitest";
import type { ProjectChoice } from "../backend";
import { findKey } from "./jira";

const TEA = { id: "1", key: "TEA", name: "Tea shop", isChosen: false, boards: [] } as ProjectChoice;

test("finds the key in what the user types or pastes", () => {
  const key = (query: string) => findKey(query, [TEA]);

  expect(key("tea-12")).toBe("TEA-12");
  expect(key("https://team-2.atlassian.net/browse/POT-7#top")).toBe("POT-7");
  expect(key("https://a.atlassian.net/jira/projects/TEA/boards/3?selectedIssue=TEA-12")).toBe(
    "TEA-12",
  );
  expect(key("order tea")).toBeUndefined();
  // Not a project of the site.
  expect(key("utf-8")).toBeUndefined();
  expect(findKey("utf-8", [])).toBe("UTF-8");
});
