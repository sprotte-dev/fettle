import {
  memo,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type {
  Board,
  Column,
  Issue,
  ListId,
  ListState,
  SavedFilter,
  SyncStatus,
  Transition,
} from "../backend";
import { placeOf, sortIssues, type Arranging, type Rank } from "../lists/arrange";
import { useArrangementPicker } from "../lists/ArrangementPicker";
import { GroupsPicker } from "../lists/GroupsPicker";
import { shownState } from "../lists/shownState";
import { NoMatch } from "../lists/ListPage";
import { useList } from "../lists/useList";
import { useActions, usePickField, useProvide, type Side } from "../shared/actions";
import { filterIssues, isFiltering, NO_FILTER, type Filter } from "../shared/filter";
import { FilterBar } from "../shared/FilterBar";
import { HoverPreview } from "../shared/HoverPreview";
import { ColumnsIcon, DashboardIcon, FilterIcon } from "../shared/icons";
import { IssuePreview } from "../shared/IssuePreview";
import { isFocusFree, isForTab } from "../shared/keys";
import { LayoutSwitch } from "../shared/LayoutSwitch";
import { useListFields } from "../shared/listFields";
import { Message, Page } from "../shared/Page";
import { rowId } from "../shared/Palette";
import { Picker } from "../shared/Picker";
import { allowedTransitions, StatusPicker, TransitionQuestions } from "../shared/statusPickers";
import { MemoryContext, useEdited } from "../shared/saved";
import { ShownPicker } from "../shared/ShownPicker";
import { ActionButton } from "../shared/Tooltip";
import { pageKey, sourceOf, useFilter } from "../shared/useFilter";
import { BoardLanes } from "./BoardLanes";
import { BoardColumn, CARD_HEIGHT, Ghost, indexBeside, type Drop } from "./BoardColumn";
import { fillColumns, findCard, nextFilled, nextVisible, waysInto, type Position } from "./columns";
import { HiddenColumns } from "./HiddenColumns";
import { cardBeside } from "./lanes";
import { useBoard, useSprint } from "./useBoard";
import { useCardSelection } from "./useCardSelection";
import { useHiddenColumns } from "./useHiddenColumns";
import { useLanes } from "./useLanes";
import { useDrag } from "../shared/useDrag";
import { isWaiting, useMoves, type CardMove } from "./useMoves";
import "./Board.css";

interface Props {
  /** A board of Jira or a project. Another one needs another instance. */
  list: ListId;
  title: string;
  /** What the user has saved for this board and looks at now. */
  savedFilter: SavedFilter | undefined;
  /** Can also be an issue that is not on the board. */
  openId: string | undefined;
  /** Whether the keys belong to this half of the window. */
  isActive: boolean;
  /** Whether the open issue lies on top of the page instead of next to it. */
  isCovered: boolean;
  /** The issue whose menu is open. */
  marked: Issue | undefined;
  sync: SyncStatus | undefined;
  rank: Rank;
  /** Only for a project. A board of Jira has an order of its own and cannot be a list. */
  arranging?: Arranging;
}

interface Drag {
  issue: Issue;
  width: number;
  /** Missing until they are loaded. */
  transitions?: Transition[];
  /** What the board shows meanwhile, so that a sync moves nothing below the mouse. */
  board: Board | null | undefined;
  issues: Issue[];
  moves: CardMove[];
}

const NO_ISSUES: Issue[] = [];
const NO_COLUMNS: Column[] = [];

export const BoardPage = memo(function BoardPage(props: Props) {
  const { list, title, savedFilter, openId, isActive, isCovered, marked, sync, rank, arranging } =
    props;
  const id = pageKey(list, savedFilter?.id);
  const actions = useActions();
  const fields = useListFields();
  const pickField = usePickField();
  const { value: saved, error: listError } = useList(list);
  const { board: savedBoard, error: boardError } = useBoard(list, rank);
  const error = listError ?? boardError;
  const arrangement = arranging?.arrangement;
  const savedIssues = useMemo(() => {
    const issues = saved?.issues ?? NO_ISSUES;
    return arrangement ? sortIssues(issues, arrangement.sort, rank, fields) : issues;
  }, [saved, arrangement, rank, fields]);
  /** Why a card could not be moved. */
  const [problem, setProblem] = useState<string>();
  const { moves: currentMoves, start, cancel } = useMoves(savedIssues, setProblem);
  const [drag, setDrag] = useState<Drag>();
  const { board, issues, moves } = drag ?? {
    board: savedBoard,
    issues: error === undefined ? savedIssues : NO_ISSUES,
    moves: currentMoves,
  };

  const { filter, setFilter, reset, isChanged, unsaved } = useFilter(list, savedFilter);
  const [isPreviewing, setPreviewing] = useState(false);
  const [isChoosingSprint, setChoosingSprint] = useState(false);
  const [isChoosingColumns, setChoosingColumns] = useState(false);
  const [isChoosingLanes, setChoosingLanes] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const filterField = useRef<HTMLInputElement>(null);
  const sprintButton = useRef<HTMLButtonElement>(null);
  const columnsButton = useRef<HTMLSpanElement>(null);

  const { sprint, choose: chooseSprint } = useSprint(board);
  const inSprint = useMemo(() => {
    if (board?.kind !== "scrum") return issues;
    const ids = new Set(sprint?.issueIds);
    return issues.filter((issue) => ids.has(issue.id));
  }, [board, sprint, issues]);
  const allColumns = board?.columns ?? NO_COLUMNS;
  const [hidden, setHidden] = useHiddenColumns(list, allColumns);
  const columns = useMemo(
    () =>
      fillColumns(
        allColumns,
        filterIssues(inSprint, filter ?? NO_FILTER, fields),
        new Map(moves.map(({ issue, column }) => [issue.id, column])),
        hidden,
      ),
    [allColumns, inSprint, filter, fields, moves, hidden],
  );
  const memory = use(MemoryContext);
  const swimlanes = board?.swimlanes;
  const laning = useLanes(list, columns, { swimlanes, issues: inSprint, rank, fields });
  const { lanes, openLanes, reachable, collapsed } = laning;
  const hasLanes = lanes.length > 0;
  const { selected, position, select, resetIndex } = useCardSelection(id, reachable, openId, moves);
  const arrangementPicker = useArrangementPicker(list, arranging, {
    by: laning.by,
    hasSwimlanes: Boolean(swimlanes),
    onChange(by) {
      // The selected card comes into sight, wherever the other lanes were the last time.
      memory.forgetScroll(id);
      laning.choose(by);
    },
  });
  const isOpen = openId !== undefined;
  const toSave = unsaved(arrangement);
  const hasCards = columns.some(({ issues }) => issues.length > 0);
  const hiddenCount = columns.filter(({ isHidden }) => isHidden).length;
  // Older saved boards only recorded the limit for the board as a whole.
  const isShortened =
    sprint && board?.sprints.some((item) => item.isShortened)
      ? sprint.isShortened
      : saved?.state.isShortened;
  const isLoaded = error === undefined && saved !== undefined && board !== undefined;

  // Also when the open issue closes, so that the arrow keys work again.
  useEffect(() => {
    if (!actions.shell.isActive()) return;
    if (isLoaded && isFocusFree(isOpen)) scroller.current?.focus();
  }, [actions.shell, isOpen, isLoaded]);

  const place = selected && arrangement && placeOf(selected, arrangement, rank, fields);
  const lane = selected && lanes.find(({ issues }) => issues.includes(selected))?.key;
  // Without lanes, every column scrolls on its own.
  const column = hasLanes ? position?.column : undefined;
  /** After any of these changes, the selected card can be anywhere. */
  const reveal = useMemo(
    () => ({ filter, arrangement, isPreviewing, place, lanesBy: laning.by, lane, column }),
    [filter, arrangement, isPreviewing, place, laning.by, lane, column],
  );
  const partId = (part: string) => `${id}/${sprint?.id ?? ""}/${part}`;
  const columnId = (index: number) => partId(columns[index].column.statusIds[0]);
  const showColumn = (id: string) => {
    // With lanes, only the header is always in sight, so that this never scrolls up or down.
    const header = document.getElementById(id)?.closest(".column")?.querySelector("h2");
    header?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const selectedColumnId = position && columnId(position.column);
  // The open issue takes some of the space.
  useEffect(() => {
    if (selectedColumnId) showColumn(selectedColumnId);
  }, [selectedColumnId, reveal, isOpen, isCovered]);

  const homeOf = (issue: Issue) => findCard(columns, issue.id)?.column;
  const move = (issue: Issue, column: number) => {
    setProblem(undefined);
    void start(issue, columns[column].column);
  };

  useDrag({
    area: scroller,
    ghost,
    handle: "[data-issue]",
    inner: ".cards",
    findTarget(x, y) {
      const column = document.elementFromPoint(x, y)?.closest("[data-column]");
      // The other half can show another board.
      return column && scroller.current?.contains(column) ? column : null;
    },
    onStart(card) {
      const issueId = card.getAttribute("data-issue")!;
      const position = findCard(reachable, issueId);
      if (!position) return false;
      const issue = select(position);
      flushSync(() =>
        setDrag({ issue, width: card.getBoundingClientRect().width, board, issues, moves }),
      );
      allowedTransitions(memory.account, issueId).then(
        (transitions) =>
          setDrag((drag) => (drag?.issue === issue ? { ...drag, transitions } : drag)),
        // Dropping the card tries again and then says why it failed.
        () => {},
      );
      return true;
    },
    onEnd(target) {
      setDrag(undefined);
      // The sync can have changed or removed it meanwhile.
      const issue = savedIssues.find((issue) => issue.id === drag?.issue.id);
      if (!issue || !target || error !== undefined) return;
      const column = Number(target.getAttribute("data-column"));
      const drop = dropOn(column);
      if (drop === "allowed" || drop === "browser") move(issue, column);
    },
  });

  function dropOn(column: number): Drop | undefined {
    if (!drag) return;
    if (homeOf(drag.issue) === column) return "home";
    const target = columns[column].column;
    // A move that still waits for Jira can always be taken back.
    const isWayBack = target.statusIds.includes(drag.issue.status.id);
    if (!drag.transitions || isWayBack) return "allowed";
    const ways = waysInto(target, drag.issue, drag.transitions);
    if (ways.length === 0) return "blocked";
    return ways.every(({ needsInput }) => needsInput) ? "browser" : "allowed";
  }

  /** Selects a card. An open issue follows. */
  function goTo(position: Position) {
    // The open issue can come from elsewhere. The next one is the selected one then.
    const isElsewhere = isOpen && openId !== selected?.id;
    const issue = isElsewhere && selected ? selected : select(position);
    if (isOpen) actions.shell.open(issue, false);
  }

  function moveAcross(side: Side) {
    if (!position) return;
    if (hasLanes) {
      const beside = cardBeside(reachable, openLanes, position, side);
      return beside && goTo(beside);
    }
    const column = nextFilled(columns, position.column, side);
    if (column === undefined) return;
    const from = document.getElementById(columnId(position.column))!;
    const to = document.getElementById(columnId(column))!;
    goTo({ column, index: indexBeside(position.index, from, to) });
  }

  function toggleColumn(index: number) {
    const { column, isHidden } = columns[index];
    if (!isHidden) return setHidden([...hidden, column]);
    flushSync(() => setHidden(hidden.filter((other) => other !== column)));
    // It can be far away from where the user has clicked.
    showColumn(columnId(index));
  }

  function toggleLane(key: string) {
    laning.toggle(key);
    const lane = openLanes.find((lane) => lane.key === key);
    if (!lane || !position || !selected || !lane.issues.includes(selected)) return;
    // The closest card of the column that is still there is next, first the one below.
    const { issues } = reachable[position.column];
    const cards = lane.cells[position.column];
    const start = issues.indexOf(cards[0]);
    const end = start + cards.length;
    if (cards.length < issues.length) {
      select({ column: position.column, index: end < issues.length ? end : start - 1 });
    }
  }

  useEdited(memory.account, (issueId, edit) => {
    if (edit.field !== "status") return;
    const issue = inSprint.find(({ id }) => id === issueId);
    const target = columns.find(({ column }) => column.statusIds.includes(edit.value.id));
    if (!issue || !target?.isHidden) return;
    actions.shell.tell(
      Promise.resolve(),
      `${issue.key} is now in the hidden column "${target.column.name}"`,
    );
  });

  const waiting = moves.find(isWaiting);
  function leave() {
    if (waiting) return cancel(waiting.issue.id);
    if (problem !== undefined) return setProblem(undefined);
    if (isPreviewing) return setPreviewing(false);
    flushSync(() => {
      reset();
      resetIndex();
    });
    scroller.current?.focus();
  }

  function changeFilter(filter: Filter) {
    setFilter(filter);
    resetIndex();
  }

  const hasSprints = board?.kind === "scrum" && board.sprints.length > 1;
  useProvide("view", {
    selected,
    move: (to) => {
      if (!position) return;
      const { column, index } = position;
      const targets = { next: index + 1, previous: index - 1, first: 0, last: Infinity };
      goTo({ column, index: targets[to] });
    },
    moveAcross,
    moveCard: (issue, side) => {
      // Not for the open issue while its lane is collapsed or its column is hidden.
      const home = findCard(reachable, issue.id)?.column;
      const current = savedIssues.find(({ id }) => id === issue.id);
      if (home === undefined || !current) return;
      const target = nextVisible(columns, home, side);
      return target === undefined ? undefined : () => move(current, target);
    },
    chooseSprint: hasSprints ? () => setChoosingSprint(true) : undefined,
    chooseColumns: columns.length > 0 ? () => setChoosingColumns(true) : undefined,
    chooseGroups: hasLanes ? () => setChoosingLanes(true) : undefined,
    preview: selected && (() => setPreviewing(!isPreviewing)),
    filter: () => {
      flushSync(() => setFilter(filter ?? NO_FILTER));
      filterField.current?.focus();
    },
    arrange: arrangementPicker.open,
    switchLayout: arranging?.onSwitchLayout,
    savedFilter,
    unsaved: toSave,
    addToDashboard: () =>
      actions.shell.addToDashboard(sourceOf(list, savedFilter?.id), toSave !== undefined),
    leave: waiting || problem !== undefined || isPreviewing || isChanged ? leave : undefined,
    focus: () => scroller.current?.focus(),
  });

  function find({ target }: MouseEvent) {
    const card = target instanceof Element && target.closest("[data-issue]");
    if (!card) return;
    return inSprint.find(({ id }) => id === card.getAttribute("data-issue"));
  }

  function onClick(event: MouseEvent) {
    const button = (event.target as Element).closest("[data-toggle-column]");
    if (button) {
      toggleColumn(Number(button.closest("[data-column]")!.getAttribute("data-column")));
      // The button is gone.
      return scroller.current?.focus();
    }
    const lane = (event.target as Element).closest("[data-toggle-lane]");
    if (lane) {
      toggleLane(lane.getAttribute("data-toggle-lane")!);
      return scroller.current?.focus();
    }
    const issue = find(event);
    if (!issue) return;
    if (isForTab(event)) return actions.shell.openInTab(issue);
    const field = (event.target as Element).closest("[data-field]");
    if (field) pickField(field.getAttribute("data-field")!, issue, field);
    else actions.shell.open(issue, false);
  }

  function onContextMenu(event: MouseEvent) {
    const issue = find(event);
    if (!issue) return;
    event.preventDefault();
    actions.shell.showMenu(issue, { x: event.clientX, y: event.clientY });
  }

  function content(): ReactNode {
    if (!drag && error !== undefined) {
      return <Message title="The board could not be loaded" text={error} />;
    }
    if (!saved || board === undefined) return null;
    if (board === null) return <Message title="This board is no longer in Jira" />;
    if (!board.columns || (inSprint.length === 0 && !saved.state.synced)) {
      return <Unloaded state={saved.state} sync={sync} />;
    }
    if (board.kind === "scrum" && !sprint) {
      return (
        <Message title="No active sprint" text="Its issues appear here once it starts in Jira." />
      );
    }
    if (!hasCards) {
      if (sprint && isShortened && sprint.issueIds.length === 0) {
        return <Message title="No cards loaded for this sprint" />;
      }
      return filter && isFiltering(filter) ? (
        <NoMatch filter={filter} />
      ) : (
        <Message title={`No issues ${sprint ? "in this sprint" : "on this board"}`} />
      );
    }
    const hiddenColumns = hiddenCount > 0 && <HiddenColumns columns={columns} dropOn={dropOn} />;
    return (
      <div
        ref={scroller}
        id={id}
        className="columns"
        role="listbox"
        aria-label={title}
        aria-activedescendant={selected && rowId(id, selected.id)}
        tabIndex={0}
        data-dragging={drag && ""}
        data-by-status={arranging && ""}
        data-lanes={hasLanes ? "" : undefined}
        onClick={onClick}
        onContextMenu={onContextMenu}
      >
        {hasLanes ? (
          <div className="lane-board">
            <BoardLanes
              key={partId(`lanes ${laning.by}`)}
              boardId={id}
              // Another way to group has its own scroll position.
              id={partId(`lanes ${laning.by}`)}
              columns={columns}
              columnId={columnId}
              lanes={lanes}
              collapsed={collapsed}
              selectedId={selected?.id}
              markedId={marked?.id}
              draggedId={drag?.issue.id}
              moves={moves}
              dropOn={dropOn}
              isByStatus={Boolean(arranging)}
              reveal={reveal}
            />
            {hiddenColumns}
          </div>
        ) : (
          <>
            {columns.map(
              ({ column, issues, isHidden }, index) =>
                !isHidden && (
                  <BoardColumn
                    key={`${index} ${columnId(index)}`}
                    boardId={id}
                    id={columnId(index)}
                    index={index}
                    name={column.name}
                    issues={issues}
                    selectedId={position?.column === index ? selected?.id : undefined}
                    markedId={marked?.id}
                    draggedId={drag?.issue.id}
                    moves={moves}
                    drop={dropOn(index)}
                    reveal={reveal}
                  />
                ),
            )}
            {hiddenCount === columns.length && (
              <Message title="All columns are hidden" action="chooseColumns" />
            )}
            {hiddenColumns}
          </>
        )}
      </div>
    );
  }

  // The user can be writing in the other half when Jira answers.
  const asked = drag || !isActive ? undefined : moves.find(({ question }) => question);
  return (
    <Page
      title={savedFilter?.name ?? title}
      subtitle={savedFilter && title}
      state={saved && shownState(list, saved.state, sync)}
      buttons={
        <>
          {arranging && <LayoutSwitch isBoard />}
          {hasSprints ? (
            <button
              ref={sprintButton}
              type="button"
              className="sprint"
              aria-haspopup="dialog"
              aria-label={`Sprint: ${sprint?.name}`}
              onClick={() => actions.run("chooseSprint")}
            >
              {sprint?.name} ▾
            </button>
          ) : (
            sprint && <span className="sprint muted">{sprint.name}</span>
          )}
          <ActionButton action="filter">
            <FilterIcon />
          </ActionButton>
          {arrangementPicker.button}
          {columns.length > 0 && (
            <span ref={columnsButton}>
              <ActionButton action="chooseColumns">
                <ColumnsIcon />
                {hiddenCount > 0 && <span className="hidden-count">{hiddenCount} hidden</span>}
              </ActionButton>
            </span>
          )}
          <ActionButton action="addToDashboard">
            <DashboardIcon />
          </ActionButton>
        </>
      }
    >
      {filter && saved && (
        <FilterBar
          issues={inSprint}
          rank={rank}
          filter={filter}
          onChange={changeFilter}
          onLeave={() => {
            if (!isFiltering(filter)) reset();
            scroller.current?.focus();
          }}
          onSave={toSave && (() => actions.run("saveFilter"))}
          textField={filterField}
        />
      )}
      {content()}
      {isLoaded && isShortened && (hasCards || !arranging) && (
        <p className="board-note muted" role="note">
          {arranging
            ? `Only the ${savedIssues.length.toLocaleString("en")} newest issues`
            : sprint?.isShortened
              ? "The board limit of 1,000 issues leaves out cards from this sprint."
              : "Only 1,000 issues are shown on this board."}
        </p>
      )}
      {problem !== undefined && (
        <div className="board-note problem" role="alert">
          <span>{problem}</span>
          <button type="button" onClick={() => setProblem(undefined)}>
            Dismiss
          </button>
        </div>
      )}

      {drag && (
        <Ghost ref={ghost} issue={drag.issue} style={{ width: drag.width, height: CARD_HEIGHT }} />
      )}
      {drag ? null : isPreviewing && !isOpen && selected ? (
        <IssuePreview
          issue={selected}
          findAnchor={() => document.getElementById(rowId(id, selected.id))}
          isBeside
        />
      ) : (
        <HoverPreview page={scroller} issues={inSprint} openId={openId} isBeside />
      )}
      {asked && (
        <MoveQuestion
          key={asked.issue.id}
          {...asked}
          anchor={document.getElementById(rowId(id, asked.issue.id)) ?? undefined}
          onClose={() => cancel(asked.issue.id)}
        />
      )}
      {arrangementPicker.picker}
      {isChoosingColumns && (
        <ShownPicker
          label="Show or hide columns"
          allLabel="Show all columns"
          anchor={columnsButton.current ?? undefined}
          parts={columns.map(({ column, issues, isHidden }) => ({
            name: column.name,
            count: issues.length,
            isHidden,
          }))}
          onToggle={toggleColumn}
          onShowAll={() => setHidden([])}
          onClose={() => setChoosingColumns(false)}
        />
      )}
      {isChoosingLanes && (
        <GroupsPicker
          groups={lanes}
          collapsed={collapsed}
          onToggle={toggleLane}
          onExpandAll={laning.expandAll}
          onClose={() => setChoosingLanes(false)}
        />
      )}
      {isChoosingSprint && board && (
        <Picker
          label="Choose sprint"
          anchor={sprintButton.current ?? undefined}
          choices={board.sprints.map(({ id, name }) => ({
            id,
            label: name,
            isChosen: id === sprint?.id,
            value: id,
          }))}
          empty=""
          onChoose={(id) => {
            chooseSprint(id);
            resetIndex();
            setChoosingSprint(false);
          }}
          onClose={() => setChoosingSprint(false)}
        />
      )}
    </Page>
  );
});

function MoveQuestion({
  question,
  column,
  ...props
}: CardMove & { anchor: Element | undefined; onClose: () => void }) {
  if (question === "status") return <StatusPicker {...props} statusIds={column.statusIds} />;
  return question && <TransitionQuestions {...props} transition={question} />;
}

function Unloaded({ state, sync }: { state: ListState; sync: SyncStatus | undefined }) {
  const error = state.error ?? sync?.error;
  if (error) return <Message title="The board could not be loaded" text={error} />;
  return <Message title="Loading the board" />;
}
