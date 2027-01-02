import { createContext } from "react";
import type { Issue, ProjectChoice, Release, ReleaseIssues } from "../backend";
import { shortDay, toDay } from "../shared/dates";

/** The IDs of those that have a page: Fettle knows none of a project that is not chosen. */
export const ReleasesContext = createContext<ReadonlySet<string>>(new Set());

export type ReleaseStatus = "unreleased" | "released" | "archived";

export const STATUS_NAMES: Record<ReleaseStatus, string> = {
  unreleased: "Unreleased",
  released: "Released",
  archived: "Archived",
};

export const statusOf = ({ isReleased, isArchived }: Release): ReleaseStatus =>
  isArchived ? "archived" : isReleased ? "released" : "unreleased";

export function findRelease(projects: ProjectChoice[], id: string) {
  for (const { releases } of projects) {
    const release = releases.find((release) => release.id === id);
    if (release) return release;
  }
}

/** The next one to release comes first, and what is over starts with the latest. */
export function inOrder(releases: Release[], status: ReleaseStatus) {
  const direction = status === "unreleased" ? 1 : -1;
  const own = releases.filter((release) => statusOf(release) === status);
  // Jira starts with the oldest one.
  if (status !== "unreleased") own.reverse();
  return own.sort((a, b) => {
    if (a.date === b.date) return 0;
    if (a.date === null) return 1;
    if (b.date === null) return -1;
    return a.date < b.date ? -direction : direction;
  });
}

/** Those that can get the issues of this one. */
export const targetsFor = (release: Release, releases: Release[]) =>
  inOrder(releases, "unreleased").filter(({ id }) => id !== release.id);

export const totalOf = ({ toDo, inProgress, done }: ReleaseIssues) => toDo + inProgress + done;

export function countIssues(issues: Issue[]): ReleaseIssues {
  const count = { toDo: 0, inProgress: 0, done: 0 };
  for (const { status } of issues) count[status.category]++;
  return count;
}

/** Days are texts that sort like the days themselves. */
export const isLate = (release: Release, now = new Date()) =>
  statusOf(release) === "unreleased" && release.date !== null && release.date < toDay(now);

/** When it was or will be released. The status is always next to it. */
export function dateText(release: Release, now = new Date()) {
  const { start, date, isReleased } = release;
  if (date !== null) {
    const day = shortDay(date, now);
    if (isReleased) return day;
    return isLate(release, now) ? `Was planned for ${day}` : `Planned for ${day}`;
  }
  if (isReleased) return "";
  return start === null ? "No date" : `Started ${shortDay(start, now)}`;
}
