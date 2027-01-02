import type { ReleaseIssues } from "../backend";
import { tip } from "../shared/Tooltip";
import { totalOf } from "./release";

const number = (count: number) => count.toLocaleString("en");

/** How much of a release is done. */
export function Progress({ issues }: { issues: ReleaseIssues }) {
  const { toDo, inProgress, done } = issues;
  const total = totalOf(issues);
  const details = `${number(done)} done, ${number(inProgress)} in progress, ${number(toDo)} to do`;
  return (
    <span className="progress" {...(total > 0 && tip(details))}>
      <svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden>
        <rect className="rest" width="100" height="4" />
        {total > 0 && (
          <>
            <rect className="doing" width={(100 * (done + inProgress)) / total} height="4" />
            <rect className="done" width={(100 * done) / total} height="4" />
          </>
        )}
      </svg>
      <span className="muted">
        {total === 0 ? "No issues" : `${number(done)} of ${number(total)} done`}
      </span>
    </span>
  );
}
