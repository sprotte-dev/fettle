import type { FilterChoice, ListId, ProjectChoice } from "../backend";
import { findRelease } from "../releases/release";

/** The lists that everyone has. */
export const OWN_LISTS: Record<Exclude<ListId, { id: string }>["kind"], string> = {
  inbox: "Inbox",
  mine: "My issues",
  sprint: "Current sprint",
  recent: "Recently opened",
};

/** Where the user types the first query. */
export const NEW_QUERY: ListId = { kind: "query", id: "" };
export const isBlankQuery = (list: ListId) => list.kind === "query" && list.id === "";

/** The name of a list or board, as the sidebar shows it. */
export function titleOf(list: ListId, projects: ProjectChoice[], jiraFilters: FilterChoice[]) {
  switch (list.kind) {
    case "project":
      return projects.find(({ id }) => id === list.id)?.name;
    case "board":
      for (const { boards } of projects) {
        const board = boards.find(({ id }) => id === list.id);
        if (board) return board.name;
      }
      return;
    case "filter":
      return jiraFilters.find(({ id }) => id === list.id)?.name;
    case "query":
      return "JQL search";
    case "releases": {
      const project = projects.find(({ id }) => id === list.id);
      return project && `${project.name} releases`;
    }
    case "release":
      return findRelease(projects, list.id)?.name;
    default:
      return Object.hasOwn(OWN_LISTS, list.kind) ? OWN_LISTS[list.kind] : undefined;
  }
}

/** The project that the page is about. */
export function projectOf(place: ListId | { kind: "dashboard" }, projects: ProjectChoice[]) {
  return projects.find(({ id, boards, releases }) => {
    switch (place.kind) {
      case "project":
      case "releases":
        return id === place.id;
      case "board":
        return boards.some((board) => board.id === place.id);
      case "release":
        return releases.some((release) => release.id === place.id);
    }
  });
}
