import {
  use,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import type {
  Issue,
  IssueList as ListContent,
  ListField,
  ListState,
  SyncStatus,
  Tile,
} from "../backend";
import { arrange, type Rank } from "../lists/arrange";
import { IssueList, ROW_HEIGHT } from "../lists/IssueList";
import { emptyMessage } from "../lists/ListPage";
import { shownState } from "../lists/shownState";
import { savedArrangement } from "../lists/useArrangement";
import { useList } from "../lists/useList";
import { ACTIONS, useActions, usePickField } from "../shared/actions";
import { filterIssues, goneFrom, NO_FILTER } from "../shared/filter";
import { MoreIcon, StateIcon } from "../shared/icons";
import { isForTab } from "../shared/keys";
import { useListFields } from "../shared/listFields";
import type { Anchor } from "../shared/Popover";
import { tip } from "../shared/Tooltip";
import { MemoryContext } from "../shared/saved";
import type { SourceInfo } from "./sources";

/** What is in a list, in the order of its own page. */
export interface Content {
  /** Those that have space. Missing until they are read. */
  issues?: Issue[];
  /** How many there are. */
  count: number;
  state?: ListState;
  /** Why they cannot be read. */
  error?: string;
  showsDue: boolean;
}

/** A list on the dashboard with everything that is known about it. */
export interface FilledTile {
  tile: Tile;
  key: string;
  title: string;
  /** Missing when it is not in the sidebar any more. */
  info: SourceInfo | undefined;
  content: Content | undefined;
  issues: Issue[];
}

interface ReaderProps {
  /** All of them show the same list, filtered or not. */
  tiles: FilledTile[];
  rank: Rank;
  onRead: (key: string, content: Content) => void;
}

/** Reads a list for the page, which has to know all of them to move between them. */
export function ListReader({ tiles, rank, onRead }: ReaderProps) {
  const { value, error } = useList(tiles[0].info!.list);
  return tiles.map(({ key, tile, info }) => (
    <TileReader
      key={key}
      info={info!}
      rows={tile.rows}
      rank={rank}
      value={value}
      error={error}
      onRead={(content) => onRead(key, content)}
    />
  ));
}

interface TileReaderProps {
  info: SourceInfo;
  rows: number;
  rank: Rank;
  value: ListContent | undefined;
  error: string | undefined;
  onRead: (content: Content) => void;
}

function TileReader({ info, rows, rank, value, error, onRead }: TileReaderProps) {
  const { list, savedFilter } = info;
  const memory = use(MemoryContext);
  const [arrangement] = useState(() => savedArrangement(memory, list, savedFilter));
  const filter = savedFilter?.view.filter ?? NO_FILTER;
  const fields = useListFields();
  const all = useMemo(() => {
    if (!value) return;
    const groups = arrange(filterIssues(value.issues, filter, fields), arrangement, rank, fields);
    return groups.flatMap((group) => group.issues);
  }, [value, filter, arrangement, rank, fields]);

  const report = useEffectEvent(onRead);
  // Before anything is drawn, so that a list seen before is there at once.
  useLayoutEffect(() => {
    report({
      issues: all?.slice(0, rows),
      count: all?.length ?? 0,
      state: value?.state,
      error,
      showsDue: arrangement.sort === "due",
    });
  }, [all, rows, value, error, arrangement]);
  return null;
}

interface TileProps {
  id: string;
  tile: FilledTile;
  selected: Issue | undefined;
  marked: Issue | undefined;
  isDragged: boolean;
  sync: SyncStatus | undefined;
  onOpen: (issue: Issue, inTab: boolean) => void;
  onOpenList: (inTab: boolean) => void;
  onFocus: () => void;
  onMenu: (anchor: Anchor) => void;
}

export function TileView({ id, tile, selected, marked, isDragged, sync, ...props }: TileProps) {
  const { key, title, info, content, issues } = tile;
  const actions = useActions();
  const fields = useListFields();
  const pickField = usePickField();
  const groups = useMemo(() => [{ key: "all", issues }], [issues]);
  const count = content?.count ?? 0;
  const state = info && shownState(info.list, content?.state, sync);
  const more = count - issues.length;
  const isRenamed = info && info.title !== title;

  const openList = (event: MouseEvent) => props.onOpenList(isForTab(event));

  function body(): ReactNode {
    if (issues.length > 0) {
      return (
        <div className="tile-list" style={{ height: issues.length * ROW_HEIGHT }}>
          <IssueList
            id={id}
            label={title}
            groups={groups}
            selected={selected}
            marked={marked}
            showsAssignee={info?.list.kind !== "mine"}
            showsDue={content?.showsDue}
            onOpen={props.onOpen}
            onPick={pickField}
            onMenu={actions.shell.showMenu}
          />
        </div>
      );
    }
    return (
      // Takes the focus like a list with issues.
      <p id={id} className="tile-note muted" tabIndex={-1}>
        {noteFor(tile, sync, fields)}
      </p>
    );
  }

  return (
    <section
      className="tile"
      aria-label={title}
      data-tile={key}
      data-dragged={isDragged || undefined}
      // A click opens an issue, which selects it anyway.
      onFocus={({ target }) => target.matches(":focus-visible") && props.onFocus()}
    >
      <header
        onContextMenu={(event) => {
          event.preventDefault();
          props.onMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        <h2>
          {info ? (
            <button type="button" {...tip(`Open ${title}`)} onClick={openList}>
              {title}
            </button>
          ) : (
            title
          )}
        </h2>
        {content?.issues && (
          <span className="muted">
            {count.toLocaleString("en")}
            {content.state?.isShortened && "+"}
          </span>
        )}
        <StateIcon state={state} />
        <span className="source muted">
          {info?.savedFilter ? info.kind : isRenamed && info.title}
        </span>
        <button
          type="button"
          className="icon-button options"
          aria-label={`Options of ${title}`}
          {...tip(ACTIONS.tileMenu.name, "tileMenu")}
          onClick={(event) => props.onMenu(event.currentTarget)}
        >
          <MoreIcon />
        </button>
      </header>
      {body()}
      {more > 0 && (
        <button type="button" className="more muted" onClick={openList}>
          {more.toLocaleString("en")} more
        </button>
      )}
    </section>
  );
}

function noteFor(
  { info, content }: FilledTile,
  sync: SyncStatus | undefined,
  fields: ListField[],
) {
  if (!info) return "Not in your sidebar any more. Its issues return together with it.";
  if (content?.error) return content.error;
  if (!content?.issues) return "Loading issues";
  if (info.savedFilter && goneFrom(info.savedFilter.view.filter, fields).length > 0) {
    return "A field of this filter is not in your lists any more.";
  }
  const { title, text } = emptyMessage(info.list, content.state, sync);
  if (content.state?.synced && !content.state.error) {
    return info.savedFilter ? "No issue matches the filter" : title;
  }
  return text ?? title;
}
