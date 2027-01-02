import { useVirtualizer } from "@tanstack/react-virtual";
import { use, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { GroupName } from "../lists/IssueList";
import { ChevronIcon } from "../shared/icons";
import { rowId } from "../shared/Palette";
import { MemoryContext } from "../shared/saved";
import { Card, ColumnTitle, GAP, PITCH, type Drop } from "./BoardColumn";
import type { FilledColumn } from "./columns";
import { heightOf, type Lane } from "./lanes";
import type { CardMove } from "./useMoves";
import { useReveal } from "./useReveal";

/** The space above the columns and their header, like in Board.css. */
const TOP = 8 + 32;
const TITLE_HEIGHT = 34;

interface Props {
  /** The start of every card ID, see `rowId`. */
  boardId: string;
  /** Names the scroll position. */
  id: string;
  columns: FilledColumn[];
  columnId: (index: number) => string;
  lanes: Lane[];
  /** The keys of the lanes that show only their title. */
  collapsed: string[];
  selectedId: string | undefined;
  /** The issue whose menu is open. */
  markedId: string | undefined;
  draggedId: string | undefined;
  moves: CardMove[];
  dropOn: (column: number) => Drop | undefined;
  /** Whether empty columns can be narrow. */
  isByStatus: boolean;
  /** Whenever this changes, the selected card scrolls into sight. */
  reveal: unknown;
}

/**
 * The columns of a board with lanes across them. All of them scroll together, in the element around
 * them. Renders only the visible cards.
 */
export function BoardLanes(props: Props) {
  const { boardId, id, columns, columnId, lanes, collapsed, selectedId, moves, reveal } = props;
  const { places } = use(MemoryContext);
  const placeKey = `scroll:${id}`;
  const root = useRef<HTMLDivElement>(null);
  const findScroller = () => root.current?.closest<HTMLElement>(".columns") ?? null;

  /** The title of a lane, or one card of every column. */
  const rows = useMemo(
    () =>
      lanes.flatMap((lane) => {
        const height = collapsed.includes(lane.key) ? 0 : heightOf(lane.cells);
        return [undefined, ...Array(height).keys()].map((index) => ({ lane, index }));
      }),
    [lanes, collapsed],
  );

  // Has to run before the virtualizer looks at the element for the first time.
  useLayoutEffect(() => {
    const scroller = findScroller()!;
    scroller.scrollTop = (places.get(placeKey) as number | undefined) ?? 0;
    const save = () => places.set(placeKey, scroller.scrollTop);
    scroller.addEventListener("scroll", save);
    return () => scroller.removeEventListener("scroll", save);
  }, [places, placeKey]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: findScroller,
    estimateSize: (index) => (rows[index].index === undefined ? TITLE_HEIGHT : PITCH),
    // The heights are only calculated again when this is another function.
    getItemKey: useCallback((index) => `${rows[index].lane.key} ${rows[index].index}`, [rows]),
    scrollMargin: TOP,
    // The title of the lane is above its first card.
    scrollPaddingStart: TOP + TITLE_HEIGHT,
    overscan: 3,
  });

  useReveal(selectedId, reveal, {
    isBack: places.has(placeKey),
    scrollToSelected() {
      const target = rows.findIndex(
        ({ lane, index }) =>
          index !== undefined && lane.cells.some((cards) => cards[index]?.id === selectedId),
      );
      if (target >= 0) virtualizer.scrollToIndex(target);
    },
  });

  const visible = columns.flatMap(({ isHidden, issues }, index) =>
    isHidden
      ? []
      : [
          {
            index,
            isNarrow: props.isByStatus && issues.length === 0,
            drop: props.dropOn(index),
          },
        ],
  );
  const gridTemplateColumns = visible
    .map(({ isNarrow }) => `minmax(${isNarrow ? 110 : 240}px, 360px)`)
    .join(" ");
  return (
    <div ref={root} className="lanes" style={{ gridTemplateColumns }}>
      {visible.map(({ index, drop }, place) => {
        const { column, issues } = columns[index];
        return (
          <section
            key={index}
            id={columnId(index)}
            className="column"
            role="group"
            aria-label={`${column.name}, ${issues.length}`}
            data-column={index}
            data-drop={drop}
            style={{ gridColumn: place + 1 }}
          >
            <ColumnTitle name={column.name} count={issues.length} drop={drop} />
          </section>
        );
      })}
      <div className="lane-rows" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map(({ key, index: row, start, size }) => {
          const { lane, index } = rows[row];
          const transform = `translateY(${start - TOP}px)`;
          if (index === undefined) {
            return (
              <div key={key} className="lane-title" style={{ transform, height: size }}>
                <button
                  type="button"
                  // The board keeps the focus, and a key does the same.
                  tabIndex={-1}
                  aria-expanded={!collapsed.includes(lane.key)}
                  data-toggle-lane={lane.key}
                >
                  <ChevronIcon />
                  <GroupName
                    title={lane.title}
                    count={lane.issues.length}
                    category={lane.category}
                    person={lane.person}
                  />
                </button>
              </div>
            );
          }
          return (
            <div
              key={key}
              className="lane-row"
              style={{ transform, height: size, gridTemplateColumns }}
            >
              {visible.map(({ index: column, drop }) => {
                const issue = lane.cells[column][index];
                return (
                  <div
                    key={column}
                    role={issue && "group"}
                    aria-label={issue && `${lane.title}, ${columns[column].column.name}`}
                    data-drop={drop}
                  >
                    {issue && (
                      <Card
                        // A sync must not turn a pressed card into another one.
                        key={issue.id}
                        id={rowId(boardId, issue.id)}
                        issue={issue}
                        start={GAP / 2}
                        isSelected={issue.id === selectedId}
                        isMarked={issue.id === props.markedId}
                        isDragged={issue.id === props.draggedId}
                        isWaiting={moves.some(
                          (move) => move.issue.id === issue.id && !move.question,
                        )}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
