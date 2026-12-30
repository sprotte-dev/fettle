import { memo, useEffect, useRef, useState } from "react";
import type { ListState, ProjectChoice, Release, SyncStatus } from "../backend";
import { GroupName } from "../lists/IssueList";
import { shownState } from "../lists/shownState";
import { useActions, useProvide, type Move } from "../shared/actions";
import { longDay } from "../shared/dates";
import { ChevronIcon } from "../shared/icons";
import { isFocusFree, isForTab } from "../shared/keys";
import { MenuItems } from "../shared/Menu";
import { Message, Page } from "../shared/Page";
import type { Anchor } from "../shared/Popover";
import { useAccount, useRemembered } from "../shared/saved";
import { tip } from "../shared/Tooltip";
import { stepsFor } from "./actions";
import { Progress } from "./Progress";
import { dateText, inOrder, isLate, STATUS_NAMES, type ReleaseStatus } from "./release";
import "./releases.css";

const STATUSES: ReleaseStatus[] = ["unreleased", "released", "archived"];

interface Props {
  title: string;
  project: ProjectChoice;
  state: ListState | undefined;
  sync: SyncStatus | undefined;
}

/** All releases of a project. */
export const ReleasesPage = memo(function ReleasesPage({ title, project, state, sync }: Props) {
  const actions = useActions();
  const { shell } = actions;
  const account = useAccount();
  const list = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useRemembered<ReleaseStatus[]>(
    `releases:${project.id}:collapsed`,
    ["archived"],
  );
  const [menu, setMenu] = useState<{ release: Release; anchor: Anchor }>();
  const { releases } = project;
  const hasReleases = releases.length > 0;
  const shown = shownState({ kind: "releases", id: project.id }, state, sync);

  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>(".release-row") ?? [])];
  function move(to: Move) {
    const all = rows();
    const index = all.indexOf(document.activeElement as HTMLElement);
    const targets = { next: index + 1, previous: index - 1, first: 0, last: all.length - 1 };
    all[Math.min(Math.max(targets[to], 0), all.length - 1)]?.focus();
  }
  const focus = () => rows()[0]?.focus();

  useEffect(() => {
    if (shell.isActive() && hasReleases && isFocusFree(false)) focus();
  }, [shell, hasReleases]);

  const create = () => shell.manageRelease({ kind: "create", projectId: project.id });
  useProvide("view", { move, focus, createRelease: create });

  const toggle = (status: ReleaseStatus) =>
    setCollapsed(
      collapsed.includes(status)
        ? collapsed.filter((other) => other !== status)
        : [...collapsed, status],
    );

  const row = (release: Release) => {
    const { id, name, description, date } = release;
    return (
      <button
        key={id}
        type="button"
        className="release-row"
        onClick={(event) => shell.showList({ kind: "release", id }, isForTab(event))}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ release, anchor: { x: event.clientX, y: event.clientY } });
        }}
      >
        <span className="name">{name}</span>
        <span className="description muted">{description}</span>
        <Progress issues={release.issues} />
        <span
          className={isLate(release) ? "date late" : "date muted"}
          {...(date && tip(longDay(date)))}
        >
          {dateText(release)}
        </span>
      </button>
    );
  };

  function content() {
    if (!hasReleases) {
      if (shown?.error) {
        return <Message title="The releases could not be loaded" text={shown.error} />;
      }
      if (!shown?.synced) return <Message title="Loading releases" />;
      return (
        <Message
          title="No releases yet"
          text="A release collects the issues that go out together."
          action="createRelease"
        />
      );
    }
    return (
      <div ref={list} className="release-list">
        {STATUSES.map((status) => {
          const own = inOrder(releases, status);
          if (own.length === 0) return;
          const isCollapsed = collapsed.includes(status);
          return (
            <section key={status} aria-label={STATUS_NAMES[status]}>
              <h2>
                <button type="button" aria-expanded={!isCollapsed} onClick={() => toggle(status)}>
                  <GroupName title={STATUS_NAMES[status]} count={own.length} />
                  <ChevronIcon />
                </button>
              </h2>
              {!isCollapsed && own.map(row)}
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <Page
      title={title}
      state={shown}
      buttons={
        <button type="button" className="new-release" onClick={create}>
          New release
        </button>
      }
    >
      {content()}
      {menu && (
        <MenuItems
          name={menu.release.name}
          items={stepsFor(menu.release, account, shell)}
          anchor={menu.anchor}
          onClose={() => setMenu(undefined)}
        />
      )}
    </Page>
  );
});
