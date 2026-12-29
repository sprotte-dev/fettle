import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { Dashboard, Issue, Source, SyncStatus } from "../backend";
import type { Rank } from "../lists/arrange";
import { ROW_HEIGHT } from "../lists/IssueList";
import {
  actionKey,
  ACTIONS,
  useActions,
  useProvide,
  type ActionId,
  type Direction,
  type Side,
  type Vertical,
} from "../shared/actions";
import { HoverPreview } from "../shared/HoverPreview";
import { MoreIcon } from "../shared/icons";
import { IssuePreview } from "../shared/IssuePreview";
import { MenuItems } from "../shared/Menu";
import { NameDialog } from "../shared/NameDialog";
import { Message, Page } from "../shared/Page";
import { rowId } from "../shared/Palette";
import { Picker } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import { listKey, MemoryContext } from "../shared/saved";
import { tip } from "../shared/Tooltip";
import { useDrag } from "../shared/useDrag";
import {
  addTile,
  changeTile,
  findTile,
  gapBeside,
  hasSource,
  moveTile,
  removeTile,
  ROWS,
  tileBeside,
  tileKey,
  type Columns,
} from "./layout";
import { allSources, findSource, type Sources } from "./sources";
import { ListReader, TileView, type Content, type FilledTile } from "./TileView";
import { useTileSelection } from "./useTileSelection";
import "./Dashboard.css";

/** Up to this width, the columns are on top of each other. `Dashboard.css` has the same number. */
const STACKED_WIDTH = 720;

const DIRECTIONS: [Direction, string, ActionId][] = [
  ["up", "Move up", "tileUp"],
  ["down", "Move down", "tileDown"],
  ["left", "Move left", "cardLeft"],
  ["right", "Move right", "cardRight"],
];

const NO_ISSUES: Issue[] = [];

interface Props {
  /** Another one needs another instance. */
  dashboard: Dashboard;
  isStart: boolean;
  /** What the user has in the sidebar. */
  sources: Sources;
  /** Everything that is known, for the names of lists that have left the sidebar. */
  knownSources: Sources;
  rank: Rank;
  openId: string | undefined;
  /** The issue whose menu is open. */
  marked: Issue | undefined;
  sync: SyncStatus | undefined;
  onChange: (columns: Columns) => void;
}

export function DashboardPage(props: Props) {
  const { dashboard, isStart, sources, rank, openId, marked, sync, onChange } = props;
  const { columns } = dashboard;
  const id = `dashboard:${dashboard.id}`;
  const actions = useActions();
  const { shell } = actions;
  const { places } = use(MemoryContext);
  const [contents, setContents] = useState(new Map<string, Content>());
  const [isPreviewing, setPreviewing] = useState(false);
  const [isAdding, setAdding] = useState(false);
  const [menu, setMenu] = useState<{ key: string; anchor: Anchor }>();
  const [renaming, setRenaming] = useState<string>();
  const [dragged, setDragged] = useState<{ key: string; title: string; width: number }>();
  const scroller = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);

  const filled = columns.map((tiles) =>
    tiles.map((tile): FilledTile => {
      const key = tileKey(tile);
      const info = findSource(tile.source, sources);
      const content = info && contents.get(key);
      const title =
        tile.name ?? (info ?? findSource(tile.source, props.knownSources))?.title ?? "Unknown list";
      return { tile, key, title, info, content, issues: content?.issues ?? NO_ISSUES };
    }),
  );
  const tiles = filled.flat();
  const tileOf = (key: string | undefined) => tiles.find((tile) => tile.key === key);
  const isLoaded = tiles.every(({ info, content }) => !info || content?.issues || content?.error);
  const { tile: current, selected, index, select } = useTileSelection(id, tiles, isLoaded, openId);
  const isOpen = openId !== undefined;
  const elementId = (key: string) => `${id}/${key}`;
  /** The element with its issues, or with the reason why there are none. */
  const bodyOf = (tile: FilledTile | undefined) =>
    tile ? document.getElementById(elementId(tile.key)) : null;
  const elementOf = (tile: FilledTile | undefined) => bodyOf(tile)?.closest(".tile");
  const slot = findTile(columns, current?.key);
  // Without the padding, like the condition in the CSS.
  const isStacked = () => scroller.current!.firstElementChild!.clientWidth <= STACKED_WIDTH;

  function focus() {
    (bodyOf(current) ?? scroller.current)?.focus({ preventScroll: true });
  }
  const focusCurrent = useEffectEvent(() => {
    const focused = document.activeElement;
    // An open issue keeps the focus. Another list must not, or it would become the current one
    // when the user returns to the window.
    const isElsewhere = focused !== document.body && !scroller.current?.contains(focused);
    if (isOpen && isElsewhere) return;
    // The user can have moved it to one of its buttons.
    if (!elementOf(current)?.contains(focused)) focus();
  });
  // Also when the open issue closes, so that the arrow keys work again. A list that moves loses the
  // focus.
  useEffect(() => {
    if (isLoaded && !isAdding) focusCurrent();
  }, [isOpen, isLoaded, isAdding, current?.key, slot?.column, slot?.index]);

  useLayoutEffect(() => {
    if (isLoaded && scroller.current) {
      scroller.current.scrollTop = (places.get(`scroll:${id}`) as number | undefined) ?? 0;
    }
  }, [isLoaded, places, id]);

  /** Goes up whenever the keyboard has moved something, which has to be in sight then. */
  const [reveal, setReveal] = useState(0);
  const showCurrent = useEffectEvent(() => {
    // The first issue comes with the name of its list.
    if (index <= 0) elementOf(current)?.scrollIntoView({ block: "nearest" });
    if (!selected) return;
    const row = document.getElementById(rowId(elementId(current!.key), selected.id));
    row?.scrollIntoView({ block: "nearest" });
  });
  const shown = useRef({ reveal, isOpen });
  useEffect(() => {
    // A dashboard that comes back stays where the user has left it.
    if (shown.current.reveal === reveal && shown.current.isOpen === isOpen) return;
    shown.current = { reveal, isOpen };
    // An open issue takes so much space that the columns can go on top of each other.
    showCurrent();
  }, [reveal, isOpen]);

  /** Goes to an issue with the keyboard. An open one follows. */
  function goTo(tile: FilledTile, index: number) {
    const issue = select(tile, index);
    setReveal((reveal) => reveal + 1);
    if (issue && isOpen) shell.open(issue, false);
  }

  function goBeside(to: Vertical) {
    const next = slot && tileBeside(columns, slot, to, isStacked());
    if (next) goTo(tileOf(tileKey(next))!, to === "up" ? -1 : 0);
  }

  function goAcross(side: Side) {
    if (!slot || isStacked()) return;
    const others = filled[slot.column + (side === "left" ? -1 : 1)];
    if (!others?.length) return;
    const top = (id: string) => document.getElementById(id)?.getBoundingClientRect().top ?? 0;
    const list = elementId(current!.key);
    const height = top(selected ? rowId(list, selected.id) : list);
    // What is at the same height, or the last list when there is nothing.
    const next = others.findLast(({ key }) => top(elementId(key)) <= height) ?? others[0];
    const row = Math.round((height - top(elementId(next.key))) / ROW_HEIGHT);
    goTo(next, Math.max(0, Math.min(row, next.issues.length - 1)));
  }

  /** Returns nothing when there is no space in that direction. */
  function mover(to: Direction) {
    const gap = slot && gapBeside(columns, slot, to, isStacked());
    if (!gap) return;
    return () => {
      onChange(moveTile(columns, current!.key, gap));
      setReveal((reveal) => reveal + 1);
    };
  }

  /** The list below is the current one then, or the one above. */
  function remove(source: Source) {
    if (slot && tileKey({ source }) === current?.key) {
      const next =
        tileBeside(columns, slot, "down", isStacked()) ?? tileBeside(columns, slot, "up", isStacked());
      if (next) select(tileOf(tileKey(next))!);
      setReveal((reveal) => reveal + 1);
    }
    onChange(removeTile(columns, source));
  }

  function openTile({ info }: FilledTile) {
    if (info?.savedFilter) shell.showFilter(info.savedFilter);
    else if (info) shell.showList(info.list);
  }

  function openMenu(tile: FilledTile, anchor: Anchor) {
    if (tile !== current) select(tile);
    setMenu({ key: tile.key, anchor });
  }

  useDrag({
    area: scroller,
    ghost,
    handle: ".tile > header",
    findTarget: (x, y) => closestGap(scroller.current!, x, y),
    onStart(header) {
      const tile = tileOf(header.parentElement!.dataset.tile);
      if (!tile) return false;
      const { width } = header.getBoundingClientRect();
      flushSync(() => setDragged({ key: tile.key, title: tile.title, width }));
      return true;
    },
    onEnd(gap) {
      const tile = tileOf(dragged?.key);
      setDragged(undefined);
      if (!tile || !(gap instanceof HTMLElement)) return;
      const [column, index] = gap.dataset.gap!.split("/").map(Number);
      const next = moveTile(columns, tile.key, { column, index });
      if (next === columns) return;
      if (tile !== current) select(tile);
      onChange(next);
    },
  });

  useProvide("view", {
    selected,
    move: (to) => {
      if (!current) return;
      const last = current.issues.length - 1;
      // The open issue can come from elsewhere. The next one is the selected one then.
      if (to === "next" && isOpen && selected && openId !== selected.id) return goTo(current, index);
      if (to === "next") return index < last ? goTo(current, index + 1) : goBeside("down");
      if (to === "previous") return index > 0 ? goTo(current, index - 1) : goBeside("up");
      goTo(current, to === "first" ? 0 : Math.max(last, 0));
    },
    moveAcross: goAcross,
    moveTile: mover,
    tileMenu:
      current &&
      (() => openMenu(current, elementOf(current)!.querySelector(".options")!)),
    addToDashboard: () => setAdding(true),
    dashboard,
    isStart,
    preview: selected && (() => setPreviewing(!isPreviewing)),
    leave: isPreviewing ? () => setPreviewing(false) : undefined,
    focus,
  });

  const listOf = ({ info }: FilledTile) => info && listKey(info.list);
  /** A saved filter shows the same list as the one it belongs to. */
  const lists = [...new Set(tiles.map(listOf))].filter((list) => list !== undefined);
  const menuTile = tileOf(menu?.key);
  const renamedTile = tileOf(renaming);
  const gap = (column: number, index: number) => (
    <div key={`gap ${index}`} className="gap" data-gap={`${column}/${index}`} />
  );
  return (
    <Page
      title={dashboard.name}
      buttons={
        <>
          {/* Next to the plus for a new issue, an icon would say too little. */}
          <button
            type="button"
            {...tip(ACTIONS.addToDashboard.name, "addToDashboard")}
            onClick={() => setAdding(true)}
          >
            Add list
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Dashboard options"
            {...tip("Dashboard options")}
            onClick={(event) => shell.showDashboardMenu(dashboard, event.currentTarget)}
          >
            <MoreIcon />
          </button>
        </>
      }
    >
      {lists.map((list) => (
        <ListReader
          key={list}
          tiles={tiles.filter((tile) => listOf(tile) === list)}
          rank={rank}
          onRead={(key, content) => setContents((contents) => new Map(contents).set(key, content))}
        />
      ))}
      {tiles.length === 0 ? (
        <Message
          title="Nothing on this dashboard yet"
          text="Add the lists that you want to keep an eye on."
          action="addToDashboard"
        />
      ) : (
        <div
          ref={scroller}
          className="dashboard"
          tabIndex={-1}
          data-dragging={dragged && ""}
          onScroll={(event) => places.set(`scroll:${id}`, event.currentTarget.scrollTop)}
        >
          <div className="dashboard-columns">
            {filled.map((tiles, column) => (
              <div key={column} className="dashboard-column">
                {gap(column, 0)}
                {tiles.length === 0 && (
                  <button type="button" className="empty-column" onClick={() => setAdding(true)}>
                    Add list
                  </button>
                )}
                {tiles.flatMap((tile, index) => [
                  <TileView
                    key={tile.key}
                    id={elementId(tile.key)}
                    tile={tile}
                    selected={tile === current ? selected : undefined}
                    marked={marked}
                    isDragged={tile.key === dragged?.key}
                    sync={sync}
                    onOpen={(issue) => {
                      select(tile, tile.issues.indexOf(issue));
                      shell.open(issue, false);
                    }}
                    onOpenList={() => openTile(tile)}
                    onFocus={() => tile !== current && select(tile)}
                    onMenu={(anchor) => openMenu(tile, anchor)}
                  />,
                  gap(column, index + 1),
                ])}
              </div>
            ))}
          </div>
        </div>
      )}

      {dragged && (
        <div ref={ghost} className="tile ghost" style={{ width: dragged.width }}>
          <header>
            <h2>{dragged.title}</h2>
          </header>
        </div>
      )}
      {dragged ? null : isPreviewing && !isOpen && selected ? (
        <IssuePreview
          issue={selected}
          findAnchor={() =>
            document.getElementById(rowId(elementId(current!.key), selected.id))
          }
        />
      ) : (
        <HoverPreview issues={tiles.flatMap(({ issues }) => issues)} openId={openId} />
      )}
      {menu && menuTile && (
        <MenuItems
          name={menuTile.title}
          items={[
            ...(menuTile.info ? [{ name: "Open the whole list", run: () => openTile(menuTile) }] : []),
            { name: "Rename", run: () => setRenaming(menuTile.key) },
            ...ROWS.filter((rows) => rows !== menuTile.tile.rows).map((rows) => ({
              name: `Show ${rows} issues`,
              run: () => onChange(changeTile(columns, menuTile.key, { rows })),
            })),
            // It belongs to the current list, and opening the menu has made this one the current one.
            ...DIRECTIONS.flatMap(([to, name, action]) => {
              const run = mover(to);
              return run ? [{ name, key: actionKey(ACTIONS[action]), run }] : [];
            }),
            {
              name: "Remove from dashboard",
              run: () => remove(menuTile.tile.source),
            },
          ]}
          anchor={menu.anchor}
          onClose={() => setMenu(undefined)}
        />
      )}
      {renamedTile && (
        <NameDialog
          title="Rename list"
          name={renamedTile.title}
          action={() => "Rename"}
          note={() => "Only on this dashboard."}
          onSave={(name) => {
            const isOwnName = name === renamedTile.info?.title;
            onChange(changeTile(columns, renamedTile.key, { name: isOwnName ? undefined : name }));
          }}
          onClose={() => setRenaming(undefined)}
        />
      )}
      {isAdding && (
        <Picker
          label="Add lists"
          placeholder="Add lists to this dashboard"
          choices={allSources(sources).map(({ source, title, kind }) => ({
            id: tileKey({ source }),
            label: title,
            hint: kind,
            isChosen: hasSource(columns, source),
            value: source,
          }))}
          empty=""
          onChoose={(source) =>
            hasSource(columns, source) ? remove(source) : onChange(addTile(columns, source))
          }
          onClose={() => setAdding(false)}
        />
      )}
    </Page>
  );
}

/** The space between two lists that is closest to the mouse. */
function closestGap(area: Element, x: number, y: number) {
  let closest: Element | null = null;
  let shortest = Infinity;
  for (const gap of area.querySelectorAll("[data-gap]")) {
    const { left, right, top, bottom } = gap.getBoundingClientRect();
    // The CSS hides one of them in a small window.
    if (left === right) continue;
    // First the column, then the height.
    const distance = Math.max(left - x, x - right, 0) * 1e4 + Math.abs(y - (top + bottom) / 2);
    if (distance < shortest) [closest, shortest] = [gap, distance];
  }
  return closest;
}
