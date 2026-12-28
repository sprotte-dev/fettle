import { use, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Issue, ListId, ListState, SyncStatus } from "../backend";
import { useActions, useProvide } from "../shared/actions";
import { filterIssues, isFiltering, NO_FILTER, type Filter } from "../shared/filter";
import { FilterBar } from "../shared/FilterBar";
import { FilterIcon } from "../shared/icons";
import { IssuePreview } from "../shared/IssuePreview";
import { Message, Page } from "../shared/Page";
import { rowId } from "../shared/Palette";
import { listKey, MemoryContext, useRemembered } from "../shared/saved";
import { ActionButton } from "../shared/Tooltip";
import { groupByStatus, IssueList } from "./IssueList";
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
};

interface Props {
  /** Another list needs another instance. */
  list: ListId;
  title: string;
  /** Can also be an issue that is not in the list. */
  openId: string | undefined;
  /** The issue whose menu is open. */
  marked: Issue | undefined;
  sync: SyncStatus | undefined;
}

export function ListPage({ list, title, openId, marked, sync }: Props) {
  const id = listKey(list);
  const actions = useActions();
  const { places } = use(MemoryContext);
  const { value: saved, error } = useList(list);
  /** Missing while the filter bar is closed. */
  const [filter, setFilter] = useRemembered<Filter | undefined>(`filter:${id}`, undefined);
  const [isPreviewing, setPreviewing] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const filterField = useRef<HTMLInputElement>(null);

  const hasGroups = list.kind !== "recent";
  const groups = useMemo(() => {
    const issues = filterIssues(saved?.issues ?? [], filter ?? NO_FILTER);
    return hasGroups ? groupByStatus(issues) : [{ issues }];
  }, [saved, filter, hasGroups]);
  const ordered = useMemo(() => groups.flatMap((group) => group.issues), [groups]);
  const { selected, move } = useSelection(id, ordered, filter, openId);
  const isOpen = openId !== undefined;
  const isLoaded = saved !== undefined;

  // Also when the open issue closes, so that the arrow keys work again.
  useEffect(() => {
    if (!isOpen && isLoaded) scroller.current?.focus();
  }, [isOpen, isLoaded]);

  const hasNoMatch = isLoaded && ordered.length === 0;
  useEffect(() => {
    if (hasNoMatch) places.delete(`scroll:${id}`);
  }, [hasNoMatch, places, id]);

  /** After filtering or opening the preview, the selected issue can be anywhere. */
  const reveal = useMemo(() => ({ filter, isPreviewing }), [filter, isPreviewing]);

  function leave() {
    if (isPreviewing) return setPreviewing(false);
    setFilter(undefined);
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
    leave: isPreviewing || filter ? leave : undefined,
  });

  return (
    <Page
      title={title}
      state={saved?.state}
      buttons={
        <ActionButton action="filter">
          <FilterIcon />
        </ActionButton>
      }
    >
      {filter && saved && (
        <FilterBar
          issues={saved.issues}
          filter={filter}
          onChange={setFilter}
          onLeave={() => {
            if (!isFiltering(filter)) setFilter(undefined);
            scroller.current?.focus();
          }}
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
            groups={groups}
            selected={selected}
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
      {isPreviewing && !isOpen && selected && (
        <IssuePreview
          issue={selected}
          findAnchor={() => document.getElementById(rowId(id, selected.id))}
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
