import { expect, test } from "vitest";
import type { ProjectChoice } from "../backend";
import { findKey } from "./jira";

const TEA: ProjectChoice = {
  id: "1",
  key: "TEA",
  name: "Tea shop",
  isChosen: false,
  boards: [],
  releases: [],
};

test("finds the key in what the user types or pastes", () => {
  const key = (query: string) => findKey(query, [TEA]);

  expect(key("tea-12")).toBe("TEA-12");
  expect(key("https://team-2.atlassian.net/browse/POT-7#top")).toBe("POT-7");
  expect(key("https://tea-2.atlassian.net")).toBeUndefined();
  expect(findKey("https://team-2.atlassian.net", [])).toBeUndefined();
  expect(key("https://team-2.atlassian.net?selectedIssue=POT-7")).toBe("POT-7");
  expect(key("https://a.atlassian.net/jira/projects/TEA/boards/3?selectedIssue=TEA-12")).toBe(
    "TEA-12",
  );
  expect(key("order tea")).toBeUndefined();
  // Not a project of the site.
  expect(key("utf-8")).toBeUndefined();
  expect(findKey("utf-8", [])).toBe("UTF-8");
});

test("keeps issue keys around bare links and prefers keys in the link itself", () => {
  const site = "https://team-2.atlassian.net";
  expect(findKey(`TEA-12 ${site}`, [TEA])).toBe("TEA-12");
  expect(findKey(`${site}\nTEA-12`, [])).toBe("TEA-12");
  expect(findKey(`${site} https://team-3.atlassian.net`, [])).toBeUndefined();
  expect(findKey(`TEA-12 ${site}/browse/POT-7`, [TEA])).toBe("POT-7");
  expect(findKey(`utf-8 ${site}`, [TEA])).toBeUndefined();
});

test("a link to a search leads to no issue of its query", () => {
  const site = "https://team-2.atlassian.net";
  expect(findKey(`${site}/issues/?jql=key%20in%20(TEA-12)`, [TEA])).toBeUndefined();
  expect(findKey(`${site}/browse/TEA-7?jql=key%20in%20(TEA-12)`, [TEA])).toBe("TEA-7");
});
