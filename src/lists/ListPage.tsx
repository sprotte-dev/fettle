import { use, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import type { Issue, ListId, ListState, Release, SavedFilter, SyncStatus } from "../backend";
import { ReleaseHeader } from "../releases/ReleaseHeader";
import { useActions, usePickField, useProvide } from "../shared/actions";
import { filterIssues, goneFrom, isFiltering, NO_FILTER, type Filter } from "../shared/filter";
import { FilterBar } from "../shared/FilterBar";
import { HoverPreview } from "../shared/HoverPreview";
import { DashboardIcon, FilterIcon } from "../shared/icons";
import { IssuePreview } from "../shared/IssuePreview";
import { isFocusFree } from "../shared/keys";
import { LayoutSwitch } from "../shared/LayoutSwitch";
import { useListFields } from "../shared/listFields";
import { Message, Page } from "../shared/Page";
import { rowId } from "../shared/Palette";
import type { Anchor } from "../shared/Popover";
import { MemoryContext, useEdited } from "../shared/saved";
import { keysText } from "../shared/text";
import { ActionButton } from "../shared/Tooltip";
import { pageKey, sourceOf, useFilter } from "../shared/useFilter";
import { arrange, placeOf, type Arranging, type Rank } from "./arrange";
import { useArrangementPicker } from "./ArrangementPicker";
import { GroupsPicker } from "./GroupsPicker";
import { IssueList } from "./IssueList";
import { isBlankQuery } from "./names";
import { QueryBar } from "./QueryBar";
import { shownState } from "./shownState";
import { statusKey } from "./statusOrder";
import { useCollapsed } from "./useCollapsed";
import { useList } from "./useList";
import { findSelectionBar, SelectionBar } from "./SelectionBar";
import { useSelection } from "./useSelection";
import { useTicks } from "./useTicks";

const NO_ISSUES: Issue[] = [];

const EMPTY: Record<ListId["kind"], ComponentProps<typeof Message>> = {
  mine: { title: "Nothing assigned to you", text: "New issues appear here by themselves." },
  sprint: {
    title: "No current sprint",
    text: "The issues of a running sprint appear here once one of them is assigned to you.",
  },
  inbox: {
    title: "Nothing new",
    text: "When someone mentions you, assigns an issue to you or changes one that you follow, it appears here.",
  },
  recent: {
    title: "Nothing opened yet",
    text: "Every issue you open appears here.",
    action: "search",
  },
  project: { title: "No issues" },
  board: { title: "No issues" },
  filter: { title: "No issues", text: "In Jira, this filter finds nothing at the moment." },
  query: { title: "No issues", text: "This query finds nothing at the moment." },
  releases: { title: "No releases yet" },
  release: {
    title: "No issues",
    text: "An issue belongs to a release when it is one of its fix versions.",
  },
};

const BLANK_QUERY: ComponentProps<typeof Message> = {
  title: "Search with JQL",
  text: "Type a query above and press Enter. A link to a search in Jira works as well.",
};

/** Empty until something is assigned to the user. */
const NEEDS_ISSUES_OF_USER: ListId["kind"][] = ["mine", "sprint"];

interface Props {
  /** Another list needs another instance. */
  list: ListId;
  title: string;
  /** What the user has saved for this list and looks at now. */
  savedFilter: SavedFilter | undefined;
  /** Only for the page of a release. */
  release?: Release;
  /** Several projects can have releases with the same name. */
  projectName?: string;
  arranging: Arranging;
  rank: Rank;
  /** Whether the user has not chosen any project yet. */
  isWithoutProjects: boolean;
  /** Can also be an issue that is not in the list. */
  openId: string | undefined;
  /** The issue whose menu is open. */
  marked: Issue | undefined;
  sync: SyncStatus | undefined;
  /** The address of the Jira site. */
  site: string | null;
}

export function ListPage(props: Props) {
  const { list, title, savedFilter, release, projectName, openId, marked, sync } = props;
  const { arranging, rank, isWithoutProjects } = props;
  const { arrangement, onSwitchLayout } = arranging;
  const id = pageKey(list, savedFilter?.id);
  const actions = useActions();
  const { account, places } = use(MemoryContext);
  const fields = useListFields();
  const pickField = usePickField();
  const { value, error } = useList(list);
  const saved = error === undefined ? value : undefined;
  const { filter, setFilter, reset, isChanged, unsaved } = useFilter(list, savedFilter);
  const arrangementPicker = useArrangementPicker(list, arranging);
  const [collapsed, setCollapsed] = useCollapsed(list, arrangement.group);
  const [isChoosingGroups, setChoosingGroups] = useState(false);
  const [isPreviewing, setPreviewing] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const filterField = useRef<HTMLInputElement>(null);
  const queryField = useRef<HTMLTextAreaElement>(null);
  const jql = list.kind === "query" ? list.id : undefined;
  /** What the user is writing there. */
  const [query, setQuery] = useState(jql ?? "");

  const matching = useMemo(
    () => filterIssues(saved?.issues ?? [], filter ?? NO_FILTER, fields),
    [saved, filter, fields],
  );
  const groups = useMemo(
    () => arrange(matching, arrangement, rank, fields),
    [matching, arrangement, rank, fields],
  );
  /** Those that the keys reach. */
  const ordered = useMemo(
    () => groups.flatMap(({ key, issues }) => (collapsed.includes(key) ? [] : issues)),
    [groups, collapsed],
  );
  const { selected, move, select } = useSelection(id, ordered, filter, arrangement, openId);
  const ticks = useTicks({
    all: saved?.issues ?? NO_ISSUES,
    visible: ordered,
    focused: selected,
    shownBy: [filter, arrangement, collapsed],
    // Fettle knows by itself who is assigned and what is in a release.
    leavesLate: list.kind !== "mine" && list.kind !== "release",
  });
  const isOpen = openId !== undefined;
  const isLoaded = saved !== undefined;
  const count = saved?.issues.length.toLocaleString("en");
  // Nobody should save another query than the one they see.
  const toSave = jql === undefined || query.trim() === jql ? unsaved(arrangement) : undefined;
  // Only a saved query stays up to date.
  const canAddToDashboard = jql === undefined || savedFilter !== undefined;

  // Also when the open issue closes, so that the arrow keys work again.
  useEffect(() => {
    if (!actions.shell.isActive()) return;
    const field = queryField.current;
    // The user is already writing another query.
    if (field && field === document.activeElement && field.value.trim() !== jql) return;
    if (isLoaded && isFocusFree(isOpen)) scroller.current?.focus();
  }, [actions.shell, jql, isOpen, isLoaded]);

  const hasNoMatch = isLoaded && matching.length === 0;
  useEffect(() => {
    if (hasNoMatch) places.delete(`scroll:${id}`);
  }, [hasNoMatch, places, id]);

  /** After any of these changes, the selected issue can be anywhere. */
  const reveal = useMemo(
    () => ({ filter, arrangement, isPreviewing }),
    [filter, arrangement, isPreviewing],
  );

  function toggleGroup(key: string) {
    if (collapsed.includes(key)) return setCollapsed(collapsed.filter((other) => other !== key));
    setCollapsed([...collapsed, key]);
    const { issues } = groups.find((group) => group.key === key)!;
    if (!selected || !issues.includes(selected)) return;
    // The closest issue that is still there is next, first the one below.
    const start = ordered.indexOf(issues[0]);
    const end = start + issues.length;
    select(end < ordered.length ? end : start - 1);
  }

  useEdited(account, (issueId, edit) => {
    if (edit.field !== "status" || arrangement.group !== "status") return;
    const issue = matching.find(({ id }) => id === issueId);
    if (!issue || !collapsed.includes(statusKey(edit.value))) return;
    actions.shell.tell(
      Promise.resolve(),
      `${issue.key} is now in the collapsed group "${edit.value.name}"`,
    );
  });

  function leave() {
    if (isPreviewing) return setPreviewing(false);
    if (ticks.hasAny) return ticks.clear();
    flushSync(reset);
    scroller.current?.focus();
  }

  const findRow = (issue: Issue) => document.getElementById(rowId(id, issue.id));
  const canMove = release !== undefined && !release.isArchived;

  function moveIssues(issues: Issue[], anchor?: Anchor) {
    if (!release) return;
    const inRelease = new Set(saved?.issues.map(({ id }) => id));
    const movable = issues.filter(({ id }) => inRelease.has(id));
    if (movable.length === 0) {
      const keys = keysText(issues.map(({ key }) => key));
      const verb = issues.length === 1 ? "is" : "are";
      return actions.shell.tell(Promise.reject(`${keys} ${verb} not in ${release.name}.`));
    }
    actions.shell.manageRelease({
      kind: "moveIssues",
      release,
      issues: movable,
      others: issues.length - movable.length,
      expectActive: ticks.ticked?.has(issues[0]) ? ticks.ticked.expectActive : undefined,
      anchor: anchor ?? (issues.length > 1 ? findSelectionBar() : findRow(movable[0])) ?? undefined,
    });
  }

  useProvide("view", {
    selected,
    ticked: ticks.ticked,
    tick: selected && (() => ticks.toggle(selected)),
    tickAll: ordered.length > 0 ? ticks.tickAll : undefined,
    extend: (to) => {
      const issue = ticks.extend(to === "down" ? 1 : -1);
      if (issue) select(ordered.indexOf(issue));
    },
    move: (to) => {
      const issue = move(to);
      if (issue && isOpen) actions.shell.open(issue, false);
    },
    preview: selected && (() => setPreviewing(!isPreviewing)),
    filter: () => {
      flushSync(() => setFilter(filter ?? NO_FILTER));
      filterField.current?.focus();
    },
    editQuery:
      jql === undefined
        ? undefined
        : () => {
            queryField.current?.focus();
            queryField.current?.select();
          },
    arrange: arrangementPicker.open,
    switchLayout: onSwitchLayout,
    chooseGroups: groups.some(({ title }) => title) ? () => setChoosingGroups(true) : undefined,
    savedFilter,
    unsaved: toSave,
    addToDashboard: canAddToDashboard
      ? () => actions.shell.addToDashboard(sourceOf(list, savedFilter?.id), toSave !== undefined)
      : undefined,
    ...(release &&
      canMove && {
        addToRelease: () => actions.shell.manageRelease({ kind: "addIssues", release }),
        moveIssues,
        editRelease: () => actions.shell.manageRelease({ kind: "edit", release }),
      }),
    leave: isPreviewing || ticks.hasAny || isChanged ? leave : undefined,
    focus: () => (isBlankQuery(list) ? queryField : scroller).current?.focus(),
  });

  return (
    <Page
      title={savedFilter?.name ?? title}
      subtitle={savedFilter ? title : projectName}
      state={saved && shownState(list, saved.state, sync)}
      buttons={
        <>
          {onSwitchLayout && <LayoutSwitch isBoard={false} />}
          <ActionButton action="filter">
            <FilterIcon />
          </ActionButton>
          {arrangementPicker.button}
          {canAddToDashboard && (
            <ActionButton action="addToDashboard">
              <DashboardIcon />
            </ActionButton>
          )}
        </>
      }
    >
      {release && <ReleaseHeader release={release} list={saved} />}
      {jql !== undefined && (
        <QueryBar
          jql={jql}
          openId={openId}
          text={query}
          onChange={setQuery}
          // Without issues, the page says it in their place.
          syncError={saved?.issues.length ? (saved.state.error ?? undefined) : undefined}
          onLeave={() => scroller.current?.focus()}
          onSave={toSave && (() => actions.run("saveFilter"))}
          textField={queryField}
          site={props.site}
        />
      )}
      {filter && saved && (
        <FilterBar
          issues={saved.issues}
          rank={rank}
          filter={filter}
          onChange={setFilter}
          onLeave={() => {
            if (!isFiltering(filter)) reset();
            scroller.current?.focus();
          }}
          onSave={toSave && jql === undefined ? () => actions.run("saveFilter") : undefined}
          textField={filterField}
        />
      )}
      {error !== undefined ? (
        <Message title="Your issues could not be loaded" text={error} />
      ) : saved && saved.issues.length === 0 ? (
        <EmptyList {...{ list, sync, isWithoutProjects }} state={saved.state} />
      ) : hasNoMatch ? (
        <NoMatch filter={filter} />
      ) : (
        saved && (
          <IssueList
            id={id}
            label={title}
            showsAssignee={list.kind !== "mine"}
            showsDue={arrangement.sort === "due"}
            groups={groups}
            collapsed={collapsed}
            onToggle={toggleGroup}
            selected={selected}
            ticked={ticks.issues}
            onTick={(issue, isRange) => {
              if (isRange) ticks.tickTo(issue);
              else ticks.toggle(issue);
              select(ordered.indexOf(issue));
            }}
            place={selected && placeOf(selected, arrangement, rank, fields)}
            marked={marked}
            onOpen={(issue, inTab) =>
              inTab ? actions.shell.openInTab(issue) : actions.shell.open(issue, false)
            }
            onPick={pickField}
            onMenu={actions.shell.showMenu}
            scroller={scroller}
            offset={places.get(`scroll:${id}`) as number | undefined}
            reveal={reveal}
            onScroll={(offset) => places.set(`scroll:${id}`, offset)}
          />
        )
      )}
      {saved?.state.isShortened && (
        <p className="shortened muted">
          {list.kind === "filter" || list.kind === "query"
            ? `Only the first ${count} issues`
            : `Only the ${count} newest issues`}
        </p>
      )}
      {ticks.hasAny && (
        <SelectionBar
          ticks={ticks}
          canMove={canMove}
          // It can cover the row with the focus.
          onShown={() => selected && findRow(selected)?.scrollIntoView({ block: "nearest" })}
          onClear={() => {
            ticks.clear();
            scroller.current?.focus();
          }}
        />
      )}
      {isPreviewing && !isOpen && selected ? (
        <IssuePreview issue={selected} findAnchor={() => findRow(selected)} />
      ) : (
        <HoverPreview page={scroller} issues={ordered} openId={openId} />
      )}
      {arrangementPicker.picker}
      {isChoosingGroups && (
        <GroupsPicker
          groups={groups}
          collapsed={collapsed}
          onToggle={toggleGroup}
          onExpandAll={() => setCollapsed([])}
          onClose={() => setChoosingGroups(false)}
        />
      )}
    </Page>
  );
}

export function NoMatch({ filter = NO_FILTER }: { filter?: Filter }) {
  return goneFrom(filter, useListFields()).length > 0 ? (
    <Message
      title="A field of this filter is missing"
      text="It is not one of the fields for your lists any more."
      action="fields"
    />
  ) : (
    <Message title="No issue matches the filter" />
  );
}

interface EmptyProps extends Pick<Props, "list" | "sync"> {
  isWithoutProjects?: boolean;
  state: ListState | undefined;
}

export function EmptyList({ list, state, sync, isWithoutProjects }: EmptyProps) {
  const message = emptyMessage(list, state, sync);
  const isEmpty = message === EMPTY[list.kind];
  if (!isEmpty || !isWithoutProjects || !NEEDS_ISSUES_OF_USER.includes(list.kind)) {
    return <Message {...message} />;
  }
  const text = `${message.text} Choose projects to see what others work on.`;
  return <Message {...message} text={text} action="projects" />;
}

/** Why there are no issues in the list. */
export function emptyMessage(
  list: ListId,
  state: ListState | undefined,
  sync: SyncStatus | undefined,
): ComponentProps<typeof Message> {
  if (isBlankQuery(list)) return BLANK_QUERY;
  if (state?.error) return { title: "The issues could not be loaded", text: state.error };
  // Fettle fills the list of opened issues itself.
  if (state?.synced || list.kind === "recent") return EMPTY[list.kind];
  if (sync?.error) return { title: "No issues yet", text: sync.error };
  return { title: "Loading issues" };
}
