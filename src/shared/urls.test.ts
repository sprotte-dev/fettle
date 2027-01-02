import { expect, test } from "vitest";
import type { ProjectChoice } from "../backend";
import examples from "../../crates/fettle-core/tests/fixtures/links.json";
import { asOtherSite, attachmentLink, findQuery, findTarget, issueLink, typedUrl } from "./urls";

const SITE = "https://tea.atlassian.net";

test("finds the issue that a link leads to", () => {
  expect(issueLink(`${SITE}/browse/tea-12`, SITE)).toEqual({ key: "TEA-12" });
  expect(issueLink(`${SITE}/browse/A_1B-7/?focusedCommentId=5#top`, SITE)).toEqual({
    key: "A_1B-7",
    commentId: "5",
  });
});

test("leaves all other links to the browser", () => {
  const others = [
    "https://pot.atlassian.net/browse/TEA-12",
    "https://tea.atlassian.net.example.com/browse/TEA-12",
    `${SITE}/browse/TEA`,
    `${SITE}/wiki/browse/TEA-12`,
    `${SITE}/jira/software/projects/TEA/boards/1?selectedIssue=TEA-12`,
    "mailto:tea@example.com",
  ];
  expect(others.filter((url) => issueLink(url, SITE))).toEqual([]);
});

test("finds the attachment that a link leads to", () => {
  const paths = [
    "/secure/attachment/12/menu.pdf",
    "/secure/attachment/12",
    "/secure/thumbnail/12/pot.png?default=false",
    "/rest/api/3/attachment/content/12",
    "/rest/api/latest/attachment/thumbnail/12",
    "/jira/rest/api/3/attachment/content/12",
    "/servicedesk/customershim/secure/attachment/12/menu.pdf",
  ];
  expect(paths.map((path) => attachmentLink(SITE + path, SITE))).toEqual(paths.map(() => "12"));

  const others = [
    "https://pot.atlassian.net/secure/attachment/12/menu.pdf",
    `${SITE}/secure/attachment/12a`,
    `${SITE}/secure/attachmentzip/12.zip`,
    `${SITE}/browse/TEA-12`,
  ];
  expect(others.filter((url) => attachmentLink(url, SITE))).toEqual([]);
});

test("completes what someone has typed, unless it has a scheme of its own", () => {
  expect(typedUrl("example.com:8080/tea")).toBe("https://example.com:8080/tea");
  expect(typedUrl("localhost:3000/tea")).toBe("https://localhost:3000/tea");
  expect(typedUrl("mailto:12@example.com")).toBe("mailto:12@example.com");
  const others = [
    "x-notes://tea",
    "x-notes:12@example.com",
    "x-notes:12",
    "tel:1234",
    "javascript:alert(1)",
  ];
  expect(others.map(typedUrl)).toEqual(others.map(() => null));
});

test("finds the query that a link leads to", () => {
  const jql = "project = TEA AND created >= -7d";
  const query = new URLSearchParams({ filter: "10001", jql });
  expect(findQuery(`${SITE}/issues/?${query}`, SITE)).toBe(jql);
  expect(findQuery(`${SITE}/jira/software/projects/TEA/issues?filter=10001`, SITE)).toBe(
    "filter = 10001",
  );
  expect(findQuery(`${SITE}/browse/TEA-12`, SITE)).toBeUndefined();
  expect(findQuery(jql, SITE)).toBeUndefined();
  // Another filter than there.
  expect(findQuery("https://pot.atlassian.net/issues/?filter=10001", SITE)).toBeUndefined();
  expect(findQuery(`https://pot.atlassian.net/issues/?${query}`, SITE)).toBeUndefined();
  const quoted = 'text ~ "see https://pot.atlassian.net/browse/TEA-12"';
  expect(findQuery(`${SITE}/issues/?jql=${quoted}`, SITE)).toBe(quoted);
  // The first link does not get the query of the next one.
  const other = `https://pot.atlassian.net/issues/?${query}`;
  expect(findQuery(`${SITE}/browse/TEA-12 ${other}`, SITE)).toBeUndefined();
  expect(findQuery(`${SITE}/issues/?jql=${jql}\n${other}`, SITE)).toBe(jql);
  // Not the address of a site, so nobody can tell whose query it is.
  expect(findQuery(`https://tea.atlassian.net.example.com/?${query}`, SITE)).toBe(jql);
});

/** Rust reads the same examples in `issue.rs`. */
test.each<{ text: string; key?: string; elsewhere?: string }>(examples)(
  "finds what $text leads to",
  ({ text, key, elsewhere }) => {
    const target = findTarget(text, [], SITE);
    expect([target.key, target.elsewhere?.name]).toEqual([key, elsewhere]);
  },
);

test("a word like a key only counts when there is such a project", () => {
  const tea: ProjectChoice = {
    id: "1",
    key: "TEA",
    name: "Tea shop",
    isChosen: false,
    boards: [],
    releases: [],
  };
  const find = (text: string) => findTarget(text, [tea], SITE);
  expect(find("utf-8")).toEqual({});
  expect(find(`utf-8 ${SITE}`)).toEqual({});
  expect(find("tea-12")).toEqual({ key: "TEA-12" });
  // A link can lead to an issue of a project that Fettle does not know.
  expect(find(`${SITE}/browse/POT-7`)).toEqual({ key: "POT-7" });
  expect(find("utf-8 https://pot.atlassian.net").elsewhere?.name).toBe("pot.atlassian.net");
});

test("opens the whole link to another site, without the text around it", () => {
  const search = "https://pot.atlassian.net/issues/?jql=key%20in%20(TEA-12)";
  const issue = "https://pot.atlassian.net/browse/TEA-12";
  const url = (text: string) => findTarget(text, [], SITE).elsewhere?.url;
  expect(url(search)).toBe(search);
  expect(url(`The kettle: ${issue}?focusedCommentId=5.`)).toBe(`${issue}?focusedCommentId=5`);
  const withReturn = `${search}&returnUrl=${SITE}/browse/TEA-5`;
  for (const link of [issue, search, withReturn]) {
    for (const text of [`(${link}).`, `(see ${link}),`, `[TEA-12](${link})`, `<${link}|TEA-12>`]) {
      expect(url(text)).toBe(link);
    }
  }
});

test("a query can contain a link to another site", () => {
  const link = "https://pot.atlassian.net/browse/TEA-12";
  expect(asOtherSite(` ${link}`, SITE)).toEqual({ name: "pot.atlassian.net", url: link });
  expect(asOtherSite(`text ~ "${link}"`, SITE)).toBeUndefined();
  expect(asOtherSite(`${SITE}/issues/?jql=text ~ "see ${link}"`, SITE)).toBeUndefined();
  expect(asOtherSite(`${SITE}/browse/TEA-12`, SITE)).toBeUndefined();
  expect(asOtherSite(`${SITE}/browse/TEA-12 ${link}`, SITE)?.url).toBe(link);
});
