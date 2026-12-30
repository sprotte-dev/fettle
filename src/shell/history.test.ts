// @vitest-environment jsdom
import { expect, test } from "vitest";
import { issue } from "../testing";
import {
  clean,
  go,
  goBack,
  goForward,
  openIssue,
  startAt,
  withoutIssue,
  type Route,
} from "./history";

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

test("a request for a comment does not start where the user was before", () => {
  const opened = openIssue(START, tea, { isPassing: true });
  opened.route.issue!.spot.top = 300;
  const asked = openIssue(opened, tea, { isPassing: false, commentId: "7" });
  const back = goBack(openIssue(asked, kettle, { isPassing: false }));
  expect(back.route.issue).toMatchObject({ comment: { id: "7" }, spot: {} });
  expect(back.route.issue!.spot.top).toBeUndefined();
});

test("no step leads to what is on the screen already", () => {
  const linked = openIssue(openIssue(START, tea, { isPassing: true }), kettle, { isPassing: false });
  const passedBack = openIssue(linked, tea, { isPassing: true });
  expect(goBack(passedBack).route.issue).toBeUndefined();

  const back = goBack(linked);
  expect(openIssue(back, tins, { isPassing: true }).future).toEqual([]);
  // The first row stays selected when there is nothing above it.
  expect(openIssue(back, tea, { isPassing: true }).future).toEqual([linked.route]);
});

test("leaves out what is gone", () => {
  const sprint: Route = { place: { kind: "sprint" } };
  const visited = go(go(START, { place: { kind: "project", id: "1" } }), sprint);
  const settle = (route: Route) => (route.place.kind === "project" ? START.route : route);
  expect(clean(visited, settle).past).toEqual([START.route]);
  expect(clean(goBack(visited), settle)).toEqual({ ...START, future: [sprint] });
  expect(clean(START, settle)).toBe(START);
});
