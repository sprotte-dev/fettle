import type { FilterChoice, ListId, ProjectChoice } from "../backend";

/** The lists that everyone has. */
const OWN_LISTS: Record<Exclude<ListId["kind"], "project" | "board" | "filter">, string> = {
  inbox: "Inbox",
  mine: "My issues",
  sprint: "Current sprint",
  recent: "Recently opened",
};

/** The name of a list or board, as the sidebar shows it. */
export function titleOf(list: ListId, projects: ProjectChoice[], jiraFilters: FilterChoice[]) {
  switch (list.kind) {
    case "project":
      return projects.find(({ id }) => id === list.id)?.name ?? "";
    case "board":
      return projects.flatMap(({ boards }) => boards).find(({ id }) => id === list.id)?.name ?? "";
    case "filter":
      return jiraFilters.find(({ id }) => id === list.id)?.name ?? "";
    default:
      return OWN_LISTS[list.kind];
  }
}

/** Whether the user can still go there. */
export function isKnown(list: ListId, projects: ProjectChoice[], jiraFilters: FilterChoice[]) {
  switch (list.kind) {
    case "project":
      return projects.some(({ id }) => id === list.id);
    case "board":
      return projects.some(({ boards }) => boards.some(({ id }) => id === list.id));
    case "filter":
      return jiraFilters.some(({ id }) => id === list.id);
    default:
      return true;
  }
}
