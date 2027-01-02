import type { FilterChoice, ListId, ProjectChoice, SavedFilter, Source } from "../backend";
import { titleOf } from "../lists/names";
import { statusOf } from "../releases/release";

/** Where the lists of a dashboard come from. */
export interface Sources {
  projects: ProjectChoice[];
  jiraFilters: FilterChoice[];
  filters: SavedFilter[];
}

export interface SourceInfo {
  source: Source;
  list: ListId;
  savedFilter?: SavedFilter;
  title: string;
  /** Tells apart what can have the same name. */
  kind?: string;
}

/** Nothing when it is not one of these. */
export function findSource(source: Source, sources: Sources): SourceInfo | undefined {
  const { projects, jiraFilters, filters } = sources;
  if (source.kind === "saved") {
    const savedFilter = filters.find(({ id }) => id === source.id);
    if (!savedFilter) return;
    const { list } = savedFilter.view;
    const name = titleOf(list, projects, jiraFilters);
    const kind = name === undefined || list.kind === "query" ? name : `Filter on ${name}`;
    return { source, list, savedFilter, title: savedFilter.name, kind };
  }
  const title = titleOf(source, projects, jiraFilters);
  if (title === undefined) return;
  return { source, list: source, title, kind: KINDS[source.kind] };
}

const KINDS: Partial<Record<ListId["kind"], string>> = {
  filter: "Jira filter",
  project: "Project",
  board: "Board",
  release: "Release",
};

/** Everything the user can put on a dashboard, in the order of the sidebar. */
export function allSources(sources: Sources): SourceInfo[] {
  const all: Source[] = [
    { kind: "mine" },
    { kind: "sprint" },
    { kind: "recent" },
    ...sources.filters.map(({ id }) => ({ kind: "saved" as const, id })),
    ...sources.jiraFilters.map(({ id }) => ({ kind: "filter" as const, id })),
    ...sources.projects.flatMap(({ id, boards, releases }) => [
      { kind: "project" as const, id },
      ...boards.map((board) => ({ kind: "board" as const, id: board.id })),
      // Hardly anything changes in the others, and there can be hundreds of them.
      ...releases
        .filter((release) => statusOf(release) === "unreleased")
        .map((release) => ({ kind: "release" as const, id: release.id })),
    ]),
  ];
  return all.flatMap((source) => findSource(source, sources) ?? []);
}
