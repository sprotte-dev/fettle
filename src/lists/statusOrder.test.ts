import { expect, test } from "vitest";
import type { KnownStatus, StatusCategory } from "../backend";
import { moveStatus, orderStatuses, rankStatuses } from "./statusOrder";

const status = (
  id: string,
  name: string,
  category: StatusCategory,
  stage = category,
): KnownStatus => ({ name, category, stage, ids: [id] });

const BACKLOG = status("1", "Backlog", "inProgress", "toDo");
const TO_DO = status("2", "To do", "toDo");
const DOING = status("3", "In progress", "inProgress");
const REVIEW = status("4", "Review", "inProgress");
const DONE = status("5", "Done", "done");
/** From open to done, like the backend returns them. */
const KNOWN = [BACKLOG, TO_DO, DOING, REVIEW, DONE];
/** The one that the user has chosen. */
const OWN = [REVIEW, BACKLOG, TO_DO, DOING, DONE];

const names = (statuses: KnownStatus[]) => statuses.map(({ name }) => name).join(", ");

test("starts with what is begun, unless the user has chosen another order", () => {
  expect(names(orderStatuses([], KNOWN).all)).toBe("In progress, Review, Backlog, To do, Done");
  expect(names(orderStatuses(OWN, KNOWN).all)).toBe("Review, Backlog, To do, In progress, Done");
});

test("puts a new status next to the others of its stage", () => {
  const triage = status("6", "Triage", "toDo");
  const blocked = status("7", "Blocked", "inProgress");
  const cancelled = status("8", "Cancelled", "done");
  const known = [triage, BACKLOG, TO_DO, DOING, blocked, REVIEW, DONE, cancelled];

  expect(names(orderStatuses(OWN, known).all)).toBe(
    "Review, Triage, Backlog, To do, In progress, Blocked, Done, Cancelled",
  );
  // Nothing of its stage is there yet.
  expect(names(orderStatuses([DOING, DONE], [TO_DO, DOING, DONE]).all)).toBe(
    "In progress, To do, Done",
  );
  expect(names(orderStatuses([TO_DO, DONE], [TO_DO, DOING, DONE]).all)).toBe(
    "In progress, To do, Done",
  );
});

test("a renamed status keeps its place, also while an issue still has the old name", () => {
  const checking = { ...REVIEW, name: "Checking" };
  const order = orderStatuses(OWN, [BACKLOG, TO_DO, DOING, checking, DONE]);

  expect(names(order.all)).toBe("Checking, Backlog, To do, In progress, Done");
  expect(rankStatuses(order).status({ ...REVIEW, id: "4" })).toBe(0);
});

test("a status that is gone for now keeps its place while others move", () => {
  const order = orderStatuses(OWN, [TO_DO, DOING, REVIEW, DONE]);
  expect(names(order.shown)).toBe("Review, To do, In progress, Done");

  const moved = moveStatus(order, 2, 0);
  expect(names(moved)).toBe("In progress, Review, Backlog, To do, Done");
  expect(names(orderStatuses(moved, KNOWN).shown)).toBe(names(moved));
  expect(names(moveStatus(order, 0, 3))).toBe("Backlog, To do, In progress, Done, Review");
});

test("places a status that is not known yet by its category", () => {
  const { status: place } = rankStatuses(orderStatuses(OWN, KNOWN));
  const blocked = { id: "7", name: "Blocked", category: "inProgress" as const };
  expect(place(blocked)).toBeGreaterThan(place({ ...DOING, id: "3" }));
  expect(place(blocked)).toBeLessThan(place({ ...DONE, id: "5" }));

  const { status: guess } = rankStatuses(orderStatuses([], []));
  expect(guess(blocked)).toBeLessThan(guess({ ...TO_DO, id: "2" }));
});

test("the columns of a project follow the order, but always lead from open to done", () => {
  const columnsOf = (own: KnownStatus[]) => {
    const { column } = rankStatuses(orderStatuses(own, KNOWN));
    const place = ({ name, ids }: KnownStatus) => column({ name, statusIds: ids });
    return names([...KNOWN].sort((a, b) => place(a) - place(b)));
  };
  expect(columnsOf([])).toBe("Backlog, To do, In progress, Review, Done");
  expect(columnsOf(OWN)).toBe("Backlog, To do, Review, In progress, Done");
});
