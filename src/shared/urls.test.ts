import { expect, test } from "vitest";
import { issueLink } from "./urls";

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
