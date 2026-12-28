import { use, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Issue, ListId, ListState, SavedFilter, SyncStatus } from "../backend";
import { useActions, useProvide } from "../shared/actions";
import { filterIssues, isFiltering, NO_FILTER } from "../shared/filter";
import { FilterBar } from "../shared/FilterBar";
import { HoverPreview } from "../shared/HoverPreview";
import { ArrangeIcon, FilterIcon } from "../shared/icons";
import { IssuePreview } from "../shared/IssuePreview";
import { Message, Page } from "../shared/Page";
import { rowId } from "../shared/Palette";
import { MemoryContext } from "../shared/saved";
import { ActionButton } from "../shared/Tooltip";
import { pageKey, useFilter } from "../shared/useFilter";
import { arrange, placeOf, type Rank } from "./arrange";
import { ArrangementPicker } from "./ArrangementPicker";
import { IssueList } from "./IssueList";
import { shownState } from "./shownState";
import { useArrangement } from "./useArrangement";
import { useList } from "./useList";
import { useSelection } from "./useSelection";

const EMPTY: Record<ListId["kind"], { title: string; text?: string }> = {
  mine: { title: "Nothing assigned to you", text: "New issues appear here by themselves." },
  sprint: {
    title: "No current sprint",
    text: "The issues of a running sprint appear here once one of them is assigned to you.",
  },
  recent: { title: "Nothing opened yet" },
  project: { title: "No issues" },
  board: { title: "No issues" },
  filter: { title: "No issues", text: "In Jira, this filter finds nothing at the moment." },
};

interface Props {
  /** Another list needs another instance. */
  list: ListId;
  title: string;
  /** What the user has saved for this list and looks at now. */
  savedFilter: SavedFilter | undefined;
  rank: Rank;
  /** Can also be an issue that is not in the list. */
  openId: string | undefined;
  /** The issue whose menu is open. */
  marked: Issue | undefined;
  sync: SyncStatus | undefined;
}

export function ListPage({ list, title, savedFilter, rank, openId, marked, sync }: Props) {
  const id = pageKey(list, savedFilter?.id);
  const actions = useActions();
  const { places } = use(MemoryContext);
  const { value: saved, error } = useList(list);
  const { filter, setFilter, reset, isChanged, unsaved } = useFilter(list, savedFilter);
  const [arrangement, setArrangement] = useArrangement(list, savedFilter);
  const [isArranging, setArranging] = useState(false);
  const [isPreviewing, setPreviewing] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const filterField = useRef<HTMLInputElement>(null);
  const arrangeButton = useRef<HTMLSpanElement>(null);

  const matching = useMemo(
    () => filterIssues(saved?.issues ?? [], filter ?? NO_FILTER),
    [saved, filter],
  );
  const groups = useMemo(() => arrange(matching, arrangement, rank), [matching, arrangement, rank]);
  const ordered = useMemo(() => groups.flatMap((group) => group.issues), [groups]);
  const { selected, move } = useSelection(id, ordered, filter, arrangement, openId);
  const isOpen = openId !== undefined;
  const isLoaded = saved !== undefined;
  const count = saved?.issues.length.toLocaleString("en");
  const toSave = unsaved(arrangement);

  // Also when the open issue closes, so that the arrow keys work again.
  useEffect(() => {
    if (!isOpen && isLoaded) scroller.current?.focus();
  }, [isOpen, isLoaded]);

  const hasNoMatch = isLoaded && ordered.length === 0;
  useEffect(() => {
    if (hasNoMatch) places.delete(`scroll:${id}`);
  }, [hasNoMatch, places, id]);

  /** After any of these changes, the selected issue can be anywhere. */
  const reveal = useMemo(
    () => ({ filter, arrangement, isPreviewing }),
    [filter, arrangement, isPreviewing],
  );

  function leave() {
    if (isPreviewing) return setPreviewing(false);
    reset();
    scroller.current?.focus();
  }

  useProvide("view", {
    selected,
    move: (to) => {
      const issue = move(to);
      if (issue && isOpen) actions.shell.open(issue, false);
    },
    preview: selected && (() => setPreviewing(!isPreviewing)),
    filter: () => {
      flushSync(() => setFilter(filter ?? NO_FILTER));
      filterField.current?.focus();
    },
    arrange: () => setArranging(true),
    savedFilter,
    unsaved: toSave,
    leave: isPreviewing || isChanged ? leave : undefined,
    focus: () => scroller.current?.focus(),
  });

  return (
    <Page
      title={savedFilter?.name ?? title}
      subtitle={savedFilter && title}
      state={saved && shownState(list, saved.state, sync)}
      buttons={
        <>
          <ActionButton action="filter">
            <FilterIcon />
          </ActionButton>
          <span ref={arrangeButton}>
            <ActionButton action="arrange">
              <ArrangeIcon />
            </ActionButton>
          </span>
        </>
      }
    >
      {filter && saved && (
        <FilterBar
          issues={saved.issues}
          filter={filter}
          onChange={setFilter}
          onLeave={() => {
            if (!isFiltering(filter)) reset();
            scroller.current?.focus();
          }}
          onSave={toSave && (() => actions.run("saveFilter"))}
          textField={filterField}
        />
      )}
      {error !== undefined ? (
        <Message title="Your issues could not be loaded" text={error} />
      ) : saved && saved.issues.length === 0 ? (
        <EmptyList list={list} state={saved.state} sync={sync} />
      ) : saved && ordered.length === 0 ? (
        <Message title="No issue matches the filter" />
      ) : (
        saved && (
          <IssueList
            id={id}
            label={title}
            showsAssignee={list.kind !== "mine"}
            showsDue={arrangement.sort === "due"}
            groups={groups}
            selected={selected}
            place={selected && placeOf(selected, arrangement, rank)}
            marked={marked}
            onOpen={(issue) => actions.shell.open(issue, false)}
            onPick={(field, issue, anchor) => actions.run(field, issue, anchor)}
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
          {list.kind === "filter" ? `Only the first ${count} issues` : `Only the ${count} newest issues`}
        </p>
      )}
      {isPreviewing && !isOpen && selected ? (
        <IssuePreview
          issue={selected}
          findAnchor={() => document.getElementById(rowId(id, selected.id))}
        />
      ) : (
        <HoverPreview issues={ordered} openId={openId} />
      )}
      {isArranging && (
        <ArrangementPicker
          list={list}
          anchor={arrangeButton.current ?? undefined}
          arrangement={arrangement}
          onChange={setArrangement}
          onClose={() => setArranging(false)}
        />
      )}
    </Page>
  );
}

interface EmptyProps {
  list: ListId;
  state: ListState;
  sync: SyncStatus | undefined;
}

function EmptyList({ list, state, sync }: EmptyProps) {
  if (state.error) return <Message title="The issues could not be loaded" text={state.error} />;
  // Fettle fills the list of opened issues itself.
  if (state.synced || list.kind === "recent") return <Message {...EMPTY[list.kind]} />;
  if (sync?.error) return <Message title="No issues yet" text={sync.error} />;
  return <Message title="Loading issues" />;
}
