import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, use, useLayoutEffect, useRef, type CSSProperties, type Ref } from "react";
import type { Issue } from "../backend";
import { PersonName } from "../shared/Avatar";
import { FlagIcon } from "../shared/FlagIcon";
import { HideIcon } from "../shared/icons";
import { ListValues } from "../shared/ListValues";
import { rowId } from "../shared/Palette";
import { MemoryContext } from "../shared/saved";
import { StatusIcon } from "../shared/StatusIcon";
import { tip } from "../shared/Tooltip";
import type { CardMove } from "./useMoves";
import { useReveal } from "./useReveal";

export const CARD_HEIGHT = 98;
export const GAP = 6;
/** From one card to the next. */
export const PITCH = CARD_HEIGHT + GAP;

/** What a column does with the dragged card. `browser` means that Jira has to ask for more. */
export type Drop = "home" | "allowed" | "browser" | "blocked";

interface Props {
  /** The start of every card ID, see `rowId`. */
  boardId: string;
  /** The ID of the element that scrolls. */
  id: string;
  index: number;
  name: string;
  issues: Issue[];
  /** Only set for the column it is in. */
  selectedId: string | undefined;
  /** The issue whose menu is open. */
  markedId: string | undefined;
  draggedId: string | undefined;
  moves: CardMove[];
  /** Missing while nothing is dragged. */
  drop: Drop | undefined;
  /** Whenever this changes, the selected card scrolls into sight. */
  reveal: unknown;
}

/** Renders only the visible cards. */
export const BoardColumn = memo(function BoardColumn(props: Props) {
  const { boardId, id, index, name, issues, selectedId, moves, drop, reveal } = props;
  const { places } = use(MemoryContext);
  const placeKey = `scroll:${id}`;
  const scroller = useRef<HTMLDivElement>(null);

  // Has to run before the virtualizer looks at the element for the first time.
  useLayoutEffect(() => {
    scroller.current!.scrollTop = (places.get(placeKey) as number | undefined) ?? 0;
  }, [places, placeKey]);
  const virtualizer = useVirtualizer({
    count: issues.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => CARD_HEIGHT,
    gap: GAP,
    paddingEnd: GAP,
    scrollPaddingEnd: GAP,
    overscan: 4,
  });

  useReveal(selectedId, reveal, {
    isBack: places.has(placeKey),
    scrollToSelected() {
      const target = issues.findIndex((issue) => issue.id === selectedId);
      if (target >= 0) virtualizer.scrollToIndex(target);
    },
  });

  return (
    <section
      className="column"
      role="group"
      aria-label={`${name}, ${issues.length}`}
      data-column={index}
      data-empty={issues.length === 0 ? "" : undefined}
      data-drop={drop}
    >
      <ColumnTitle name={name} count={issues.length} drop={drop} />
      <div
        ref={scroller}
        id={id}
        className="cards"
        onScroll={(event) => places.set(placeKey, event.currentTarget.scrollTop)}
      >
        <div style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map(({ index, start }) => {
            const issue = issues[index];
            return (
              <Card
                key={issue.id}
                id={rowId(boardId, issue.id)}
                issue={issue}
                start={start}
                isSelected={issue.id === selectedId}
                isMarked={issue.id === props.markedId}
                isDragged={issue.id === props.draggedId}
                isWaiting={moves.some((move) => move.issue.id === issue.id && !move.question)}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
});

interface TitleProps {
  name: string;
  count: number;
  drop: Drop | undefined;
}

export function ColumnTitle({ name, count, drop }: TitleProps) {
  return (
    <h2>
      <span className="name" {...tip(name)}>
        {name}
      </span>{" "}
      <span className="muted">{count}</span>
      {drop === "browser" && <span className="hint muted">Opens in Jira</span>}
      {/* The keyboard has its own way to hide it. */}
      <button
        type="button"
        className="icon-button hide"
        tabIndex={-1}
        aria-label={`Hide ${name}`}
        data-toggle-column
        {...tip("Hide column")}
      >
        <HideIcon />
      </button>
    </h2>
  );
}

/** The card at the same height in the column next to it. */
export function indexBeside(index: number, from: HTMLElement, to: HTMLElement) {
  const height = index * PITCH - from.scrollTop;
  const visible = Math.min(Math.max(height, 0), from.clientHeight - PITCH);
  return Math.round((visible + to.scrollTop) / PITCH);
}

interface CardProps {
  id: string;
  issue: Issue;
  start: number;
  isSelected: boolean;
  isMarked: boolean;
  isDragged: boolean;
  /** Its new status is not saved yet, because Jira has to say more about it first. */
  isWaiting: boolean;
}

export const Card = memo(function Card({ id, issue, start, ...props }: CardProps) {
  return (
    <div
      id={id}
      className="card"
      role="option"
      aria-selected={props.isSelected}
      data-issue={issue.id}
      data-flagged={issue.isFlagged || undefined}
      data-marked={props.isMarked || undefined}
      data-dragged={props.isDragged || undefined}
      data-waiting={props.isWaiting || undefined}
      style={{ transform: `translateY(${start}px)`, height: CARD_HEIGHT }}
    >
      <CardContent issue={issue} />
    </div>
  );
});

interface GhostProps {
  ref: Ref<HTMLDivElement>;
  issue: Issue;
  style: CSSProperties;
}

/** The card that follows the mouse. */
export function Ghost({ ref, issue, style }: GhostProps) {
  return (
    <div
      ref={ref}
      className="card ghost"
      data-flagged={issue.isFlagged || undefined}
      style={style}
      aria-hidden
    >
      <CardContent issue={issue} />
    </div>
  );
}

function CardContent({ issue }: { issue: Issue }) {
  const { key, summary, status, kind, priority, assignee, labels } = issue;
  return (
    <>
      <div className="top muted">
        <span className="status" data-field="status" {...tip(status.name, "status")}>
          <StatusIcon status={status} isNamed />
        </span>
        <span className="key">{key}</span>
        {issue.isFlagged && <FlagIcon />}
        <span
          className="assignee"
          data-field="assignee"
          {...tip(assignee?.name ?? "Unassigned", "assignee")}
        >
          <PersonName person={assignee} none="Unassigned" />
        </span>
      </div>
      <p className="summary">{summary}</p>
      <div className="facts muted">
        {kind && <span>{kind.name}</span>}
        {priority && (
          <span data-field="priority" {...tip(priority.name, "priority")}>
            {priority.name}
          </span>
        )}
        <ListValues issue={issue} />
        {labels.map((label) => (
          <span key={label} className="label">
            {label}
          </span>
        ))}
      </div>
    </>
  );
}
