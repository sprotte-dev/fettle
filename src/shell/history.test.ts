// @vitest-environment jsdom
import { expect, test } from "vitest";
import { issue } from "../testing";
import { go, goBack, goForward, openIssue, startAt, withoutIssue } from "./history";

const [tea, kettle, tins] = [1, 2, 3].map((id) => issue(id, `Issue ${id}`, "toDo"));
const START = startAt({ place: { kind: "mine" } });

test("leads back and forward until the user goes somewhere else", () => {
  const sprint = go(START, { place: { kind: "sprint" } });
  const back = goBack(sprint);
  expect(back.route.place.kind).toBe("mine");
  expect(goForward(back).route.place.kind).toBe("sprint");
  expect(goBack(back)).toEqual(back);

  const elsewhere = go(back, { place: { kind: "recent" } });
  expect(goForward(elsewhere)).toEqual(elsewhere);
  expect(goBack(elsewhere).route.place.kind).toBe("mine");
});

test("does not come back to issues that the user only passes in a list", () => {
  const first = openIssue(START, tea, { isPassing: true });
  const passed = openIssue(first, kettle, { isPassing: true });
  const linked = openIssue(passed, tins, { isPassing: false });
  const closed = go(linked, withoutIssue(linked.route));

  const ids = [];
  for (let at = goBack(closed); ; at = goBack(at)) {
    ids.push(at.route.issue?.id);
    if (at.past.length === 0) break;
  }
  expect(ids).toEqual(["3", "2", undefined]);
});

test("finds the place in an issue again instead of its comment", () => {
  const opened = openIssue(START, tea, { isPassing: true, commentId: "7" });
  opened.route.issue!.spot.top = 300;
  const back = goBack(openIssue(opened, kettle, { isPassing: false }));
  expect(back.route.issue).toMatchObject({ comment: undefined, spot: { top: 300 } });
});
