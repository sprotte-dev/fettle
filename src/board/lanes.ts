import type { Issue, ListField, Swimlanes } from "../backend";
import {
  arrange,
  findField,
  isByField,
  sortBy,
  type LaneGrouping,
  type Rank,
} from "../lists/arrange";
import type { IssueGroup } from "../lists/IssueList";
import type { Side } from "../shared/actions";
import { findCard, nextFilled, type FilledColumn, type Position } from "./columns";

/** A row of a board that goes across its columns. */
export interface Lane extends IssueGroup {
  title: string;
  /** Its cards in every column. Those of hidden columns are missing. */
  cells: Issue[][];
}

interface Laid {
  swimlanes: Swimlanes | null | undefined;
  /** Every issue of the board, also those that a filter hides. */
  issues: Issue[];
  rank: Rank;
  /** Those that the user has chosen for lists. */
  fields: ListField[];
}

/** What the user has chosen, unless there is nothing like that any more. */
export function knownGrouping(
  by: LaneGrouping,
  { swimlanes, fields }: Pick<Laid, "swimlanes" | "fields">,
): LaneGrouping {
  if (by === "jira") return swimlanes ? by : "none";
  return isByField(by) && !findField(by, fields) ? "none" : by;
}

/** Divides the cards into lanes and keeps their order. A lane without a visible card is left out. */
export function fillLanes(columns: FilledColumn[], by: LaneGrouping, board: Laid): Lane[] {
  if (by === "none") return [];
  const places = new Map(
    columns.flatMap(({ issues, isHidden }, column) =>
      isHidden ? [] : issues.map(({ id }) => [id, column] as const),
    ),
  );
  // The hidden cards count here, so that hiding one never moves the others.
  const groups = groupCards(by, board).filter(({ issues }) => issues.length > 0);
  // Jira has lanes for other cards than these. Those of nobody are a lane like that of a person.
  const isRest = by === "jira" && board.swimlanes?.by !== "assignee";
  if (isRest && groups.every(({ key }) => !key)) return [];
  return groups.flatMap(({ title = "", ...group }) => {
    const issues = group.issues.filter(({ id }) => places.has(id));
    if (issues.length === 0) return [];
    const cells: Issue[][] = columns.map(() => []);
    for (const issue of issues) cells[places.get(issue.id)!].push(issue);
    return [{ ...group, title, issues, cells }];
  });
}

function groupCards(
  by: Exclude<LaneGrouping, "none">,
  { swimlanes, issues, rank, fields }: Laid,
): IssueGroup[] {
  if (by === "epic") return groupByParent(issues, "epic");
  // The board has sorted them already.
  if (by !== "jira") return arrange(issues, { sort: "jira", group: by }, rank, fields);
  switch (swimlanes?.by) {
    case "queries": {
      const { lanes, rest } = swimlanes;
      // The first lane that has an issue wins.
      const byIssue = new Map(
        [...lanes].reverse().flatMap(({ id, issueIds }) => issueIds.map((it) => [it, id])),
      );
      const others = { key: "", title: rest, issues: issues.filter(({ id }) => !byIssue.has(id)) };
      return [
        ...lanes.map(({ id, name }) => ({
          key: id,
          title: name,
          issues: issues.filter((issue) => byIssue.get(issue.id) === id),
        })),
        others,
      ];
    }
    case "assignee": {
      const groups = arrange(issues, { sort: "jira", group: "assignee" }, rank);
      if (!swimlanes.unassignedFirst) return groups;
      return sortBy(groups, ({ key }) => (key ? 1 : 0));
    }
    case "project":
      return groupInOrder(
        issues,
        "No project",
        ({ project }) => project && [project.id, project.name],
      );
    case "story":
    case "epic":
      return groupByParent(issues, swimlanes.by);
    case undefined:
      return [];
  }
}

/** The parent of a subtask is a story, and the parent of everything else is an epic. */
function groupByParent(issues: Issue[], by: "story" | "epic") {
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const parentOf = ({ kind, parent }: Issue) => {
    if (by === "story") return kind?.isSubtask ? parent : null;
    // Jira does not say more about a story that is not on the board.
    return kind?.isSubtask ? parent && byId.get(parent.id)?.parent : parent;
  };
  const names = new Map(
    issues.flatMap((issue) => {
      const parent = parentOf(issue);
      if (!parent) return [];
      // The card of the parent knows its latest summary.
      const { key, summary } = byId.get(parent.id) ?? parent;
      return [[parent.id, `${key} ${summary}`]];
    }),
  );
  return groupInOrder(issues, by === "epic" ? "No epic" : "Everything else", (issue) => {
    // The card of the parent itself is with the others.
    const id = names.has(issue.id) ? issue.id : parentOf(issue)?.id;
    return id === undefined ? null : [id, names.get(id)!];
  });
}

/** The group whose first card comes first is the first one, and `rest` is the last. */
function groupInOrder(
  cards: Issue[],
  rest: string,
  groupOf: (issue: Issue) => [key: string, title: string] | null,
): IssueGroup[] {
  const groups = new Map<string, IssueGroup>();
  const others: IssueGroup = { key: "", title: rest, issues: [] };
  for (const issue of cards) {
    const own = groupOf(issue);
    if (!own) {
      others.issues.push(issue);
      continue;
    }
    const [key, title] = own;
    const group = groups.get(key) ?? { key, title, issues: [] };
    groups.set(key, group);
    group.issues.push(issue);
  }
  return [...groups.values(), others];
}

/** The columns with the cards of these lanes only, one lane after the other. */
export const stackLanes = (columns: FilledColumn[], lanes: Lane[]) =>
  columns.map((column, index) => ({
    ...column,
    issues: lanes.flatMap(({ cells }) => cells[index]),
  }));

/** The number of cards in the longest column. */
export const heightOf = (cells: Lane["cells"]) => Math.max(...cells.map((cards) => cards.length));

/**
 * The card in the next column on that side: in the same lane if it has one there, or else the
 * closest one.
 */
export function cardBeside(
  columns: FilledColumn[],
  lanes: Lane[],
  { column, index }: Position,
  side: Side,
): Position | undefined {
  const { id } = columns[column].issues[index];
  const isHere = (issue: Issue) => issue.id === id;
  const lane = lanes.findIndex(({ cells }) => cells[column].some(isHere));
  const row = lanes[lane].cells[column].findIndex(isHere);
  const next = nextFilled(columns, column, side);
  if (next === undefined) return;
  const cards = lanes[lane].cells[next];
  if (cards.length > 0) return findCard(columns, cards[Math.min(row, cards.length - 1)].id);
  // How far down the cards are, counted in rows.
  let top = 0;
  let own = 0;
  const places: { card: Issue; row: number }[] = [];
  for (const { cells } of lanes) {
    if (cells === lanes[lane].cells) own = top + row;
    for (const [index, card] of cells[next].entries()) places.push({ card, row: top + index });
    // The title of the lane has a row as well.
    top += 1 + heightOf(cells);
  }
  const [closest] = sortBy(places, (place) => Math.abs(place.row - own));
  return findCard(columns, closest.card.id);
}
