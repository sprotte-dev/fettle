import { expect, test } from "vitest";
import { attachmentLink, issueLink } from "./urls";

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
