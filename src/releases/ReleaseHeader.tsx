import { useState } from "react";
import type { IssueList, Release } from "../backend";
import { useActions } from "../shared/actions";
import { MoreIcon } from "../shared/icons";
import { MenuItems } from "../shared/Menu";
import type { Anchor } from "../shared/Popover";
import { useAccount } from "../shared/saved";
import { longDay } from "../shared/dates";
import { tip } from "../shared/Tooltip";
import { stepsFor } from "./actions";
import { Progress } from "./Progress";
import { countIssues, dateText, isLate, STATUS_NAMES, statusOf } from "./release";
import "./releases.css";

interface Props {
  release: Release;
  /** Missing while they are read. */
  list: IssueList | undefined;
}

/** What is known about a release, above its issues. */
export function ReleaseHeader({ release, list }: Props) {
  const { shell } = useActions();
  const account = useAccount();
  const [menu, setMenu] = useState<Anchor>();
  const [next, ...others] = stepsFor(release, account, shell);
  // The user's own changes count at once, but only when all issues are here.
  const isComplete = list?.state.synced && !list.state.isShortened;
  const issues = isComplete ? countIssues(list.issues) : release.issues;
  const { start, date, description } = release;
  const days = [start && `Start: ${longDay(start)}`, date && `Release: ${longDay(date)}`];
  const dates = days.filter(Boolean).join(", ");
  return (
    <section className="release-header" aria-label={`About ${release.name}`}>
      <div>
        <span className="release-status" data-status={statusOf(release)}>
          {STATUS_NAMES[statusOf(release)]}
        </span>
        <span className={isLate(release) ? "date late" : "date muted"} {...(dates && tip(dates))}>
          {dateText(release)}
        </span>
        <Progress issues={issues} />
        <span className="steps">
          {!release.isArchived && (
            <button
              type="button"
              className="step"
              onClick={({ currentTarget: anchor }) =>
                shell.manageRelease({ kind: "addIssues", release, anchor })
              }
            >
              Add issues
            </button>
          )}
          <button type="button" className="step" onClick={next.run}>
            {next.name}
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={`Options of ${release.name}`}
            {...tip("Edit, archive or delete")}
            onClick={(event) => setMenu(event.currentTarget)}
          >
            <MoreIcon />
          </button>
        </span>
      </div>
      {description && <p>{description}</p>}
      {menu && (
        <MenuItems
          name={release.name}
          items={others}
          anchor={menu}
          onClose={() => setMenu(undefined)}
        />
      )}
    </section>
  );
}
