import { expect, test } from "vitest";
import type { ChangedField, Issue, NewsEvent } from "../backend";
import { describe, latestNews, quoteOf, sectionOf, sentence } from "./news";

const PEOPLE = ["Sam Potter", "Alex Mug", "Kim Kettle", "Robin Spoon"];

type News = NewsEvent extends infer E
  ? E extends NewsEvent
    ? Omit<E, keyof Common>
    : never
  : never;
type Common = Pick<NewsEvent, "id" | "created" | "author" | "isForUser" | "isRead">;

let count = 0;
const by = (person: number, news: News, isForUser = true, isRead = false) =>
  ({
    id: String(++count),
    created: "2026-12-01T10:00:00Z",
    author: { id: String(person), name: PEOPLE[person] },
    isForUser,
    isRead,
    ...news,
  }) as NewsEvent;

const comment = (text: string, mentionsUser = false): News => ({
  kind: "comment",
  commentId: text,
  text,
  mentionsUser,
});
const status = (from: string, to: string): News => ({ kind: "changed", field: "status", from, to });
const assigned = (to: string | null, toUser = false, fromUser = false): News => ({
  kind: "assigned",
  to,
  toUser,
  fromUser,
});
const say = (...events: NewsEvent[]) => sentence(describe(events));

test("puts what matters most first and names everyone once", () => {
  expect(
    say(
      by(0, status("To Do", "In Progress")),
      by(0, comment("Which one?", true)),
      by(1, comment("The blue one")),
    ),
  ).toBe(
    "Sam Potter mentioned you: “Which one?” · Alex Mug commented: “The blue one” · Sam Potter moved this from To Do to In Progress",
  );
  expect(say(by(0, assigned("Me", true)), by(0, comment("Please")))).toBe(
    "Sam Potter assigned this to you · commented: “Please”",
  );
});

test("counts comments and names those who wrote them, the latest first", () => {
  expect(say(by(0, comment("One")), by(1, comment("Two")), by(0, comment("Three")))).toBe(
    "Sam Potter and Alex Mug wrote 3 comments: “Three”",
  );
  expect(say(...[0, 1, 2, 3].map((person) => by(person, comment("Hi"))))).toBe(
    "Robin Spoon, Kim Kettle and 2 others wrote 4 comments: “Hi”",
  );
});

test("a status that moved several times is one step", () => {
  expect(say(by(0, status("To Do", "In Progress")), by(1, status("In Progress", "Done")))).toBe(
    "Alex Mug moved this from To Do to Done",
  );
  expect(say(by(0, status("To Do", "Done")), by(0, status("Done", "To Do")))).toBe(
    "Sam Potter moved this to To Do",
  );
});

test("says who has the issue now", () => {
  expect(say(by(0, assigned("Kim Kettle", false, true)))).toBe(
    "Sam Potter assigned this to Kim Kettle instead of you",
  );
  expect(say(by(0, assigned("Sam Potter")))).toBe("Sam Potter took this over");
  expect(say(by(0, assigned(null, false, true)))).toBe("Sam Potter unassigned you");
});

test("names the other fields", () => {
  const change = (field: ChangedField, from: string | null, to: string | null) =>
    by(0, { kind: "changed", field, from, to });
  expect(say(change("priority", "Low", "High"))).toBe("Sam Potter changed the priority to High");
  expect(say(change("due", "2026-12-01", null))).toBe("Sam Potter removed the due date");
  expect(say(change("attachment", null, "tea.png"))).toBe("Sam Potter attached tea.png");
  expect(say(change("attachment", "tea.png", null))).toBe("Sam Potter removed tea.png");
  expect(say(change("priority", "High", null))).toBe("Sam Potter removed the priority");
  expect(say(change("summary", "Tea", "Green tea"))).toBe("Sam Potter changed the summary");
  expect(say(change("description", null, null))).toBe("Sam Potter changed the description");
  expect(
    say(
      change("priority", null, "Low"),
      change("priority", "Low", "High"),
      change("sprint", null, "A"),
    ),
  ).toBe("Sam Potter changed the priority and the sprint");
});

test("names the fields that a team has added like Jira does", () => {
  const entered = (field: string) => by(0, { kind: "entered", field });
  const changed = (field: string, to: string | null) =>
    by(0, { kind: "fieldChanged", field, to }, false);
  expect(say(entered("Reviewer"))).toBe("Sam Potter added you as Reviewer");
  expect(say(changed("Story points", "3"), entered("Reviewer"), entered("QA engineer"))).toBe(
    "Sam Potter added you as Reviewer and QA engineer · changed Story points to 3",
  );
  expect(say(entered("Reviewer"), by(1, { kind: "entered", field: "QA engineer" }))).toBe(
    "Sam Potter added you as Reviewer · Alex Mug added you as QA engineer",
  );
  const namesake = { ...entered("QA engineer"), author: { id: "other", name: "Sam Potter" } };
  expect(describe([entered("Reviewer"), namesake as NewsEvent])).toHaveLength(2);
  expect(say(changed("Planned for", null))).toBe("Sam Potter changed Planned for");
  const priority = by(0, { kind: "changed", field: "priority", from: "Low", to: "High" });
  expect(say(priority, changed("Severity", "Low"))).toBe(
    "Sam Potter changed the priority and Severity",
  );
  const created = { kind: "created", assignsUser: false, mentionsUser: false } as const;
  expect(say(by(0, { ...created, userAs: "Reviewer" }))).toBe(
    "Sam Potter created this with you as Reviewer",
  );
});

test("one event for the user is enough for their section, until it is read", () => {
  const item = (...events: NewsEvent[]) => ({ issue: {} as never, events });
  const quiet = by(0, status("To Do", "Done"), false);
  expect(sectionOf(item(quiet))).toBe("others");
  expect(sectionOf(item(by(0, comment("Hi")), quiet))).toBe("forUser");
  const read = [by(0, comment("One"), true, true), by(0, comment("Two"), true, true)];
  expect(sectionOf(item(...read, quiet))).toBe("others");
  expect(sectionOf(item(...read))).toBe("read");
  expect(latestNews(item(...read, quiet))).toEqual([quiet]);
  expect(latestNews(item(...read))).toEqual([read[1]]);
});

test("the quoted comment is the latest mention, or else the latest comment", () => {
  const quoted = (...events: NewsEvent[]) => quoteOf({ issue: {} as Issue, events })?.commentId;
  expect(quoted(by(0, comment("a")), by(1, comment("b", true)), by(2, comment("c")))).toBe("b");
  expect(quoted(by(0, comment("a")), by(1, comment("b")), by(2, status("To do", "Done")))).toBe(
    "b",
  );
  expect(quoted(by(0, assigned("Me", true)), by(0, comment("a")))).toBe("a");
  expect(quoted(by(0, status("To do", "Done")))).toBeUndefined();
  // Only the last thing that happened is in a row without anything new.
  expect(
    quoted(by(0, comment("a"), true, true), by(0, status("To do", "Done"), true, true)),
  ).toBeUndefined();
});
