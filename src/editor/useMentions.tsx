import type { EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useState,
  type CSSProperties,
} from "react";
import type { Person } from "../backend";
import { Avatar } from "../shared/Avatar";
import { isRealMove } from "../shared/hover";
import { rowId } from "../shared/Palette";
import { nextTo } from "../shared/Popover";
import { finder } from "../shared/text";
import { raise } from "../shared/Tooltip";
import type { People } from "./Editor";
import { schema } from "./schema";
import { besideLine } from "./views";

const MOST_ROWS = 8;
/** How long typing has to stop before Jira is asked. */
const PAUSE = 250;
const SIZE = { width: 280, height: MOST_ROWS * 28 + 8 };

/** What the user has typed behind an @ in front of the cursor. A name can have two words. */
function mentionAt({ selection: { empty, $from } }: EditorState) {
  const { parent, parentOffset, pos } = $from;
  if (!empty || !parent.type.allowsMarkType(schema.marks.link)) return;
  const text = parent.textBetween(0, parentOffset, undefined, "\ufffc");
  const query = /(?:^|[\s(\ufffc])@((?:[^\s@\ufffc]+(?: [^\s@\ufffc]*)?)?)$/.exec(text)?.[1];
  return query === undefined ? undefined : { query, from: pos - query.length - 1, to: pos };
}

/** The list of people that opens with an @. The text field keeps the focus. */
export function useMentions(
  view: EditorView | undefined,
  state: EditorState | undefined,
  people: People | undefined,
  isFocused: boolean,
) {
  const listId = useId();
  /** Where the @ is whose list the user has closed. */
  const [closed, setClosed] = useState<number>();
  const mention = state && people && isFocused ? mentionAt(state) : undefined;
  const from = mention?.from;
  if (closed !== undefined && closed !== from) setClosed(undefined);
  const query = from === closed ? undefined : mention?.query;

  const [saved, setSaved] = useState<Person[]>([]);
  const [found, setFound] = useState<{ query: string; people: Person[] }>();
  const [selection, setSelection] = useState({ query: "", index: 0 });
  const [style, setStyle] = useState<CSSProperties>();
  const scope = people?.scope;
  const [previous, setPrevious] = useState(scope);
  if (scope !== previous) {
    setPrevious(scope);
    setSaved([]);
    setFound(undefined);
    setSelection({ query: "", index: 0 });
    setClosed(undefined);
  }

  const isOpen = query !== undefined;
  const loadSaved = useEffectEvent(() => people?.saved() ?? Promise.resolve([]));
  useEffect(() => {
    if (!isOpen) return;
    let isOutdated = false;
    // Without them, there are still those from Jira.
    loadSaved().then(
      (people) => {
        if (!isOutdated) setSaved(people);
      },
      () => {},
    );
    return () => {
      isOutdated = true;
    };
  }, [isOpen, scope]);

  const find = useEffectEvent((query: string) => people?.find(query) ?? Promise.resolve([]));
  useEffect(() => {
    if (!query?.trim()) return;
    let isOutdated = false;
    const timer = setTimeout(async () => {
      // Without a connection, there are still the saved ones.
      const people = await find(query.trim()).catch(() => []);
      if (!isOutdated) setFound({ query, people });
    }, PAUSE);
    return () => {
      isOutdated = true;
      clearTimeout(timer);
    };
  }, [query, scope]);

  const matches = query === undefined ? [] : choose(query, saved, found);
  const index = selection.query === query ? Math.min(selection.index, matches.length - 1) : 0;
  const select = (index: number) => setSelection({ query: query!, index });
  const isShown = matches.length > 0;

  useLayoutEffect(() => {
    if (!isShown || from === undefined) return;
    const place = () =>
      setStyle({ ...nextTo(besideLine(view!, from, SIZE.height), SIZE), width: SIZE.width });
    place();
    window.addEventListener("scroll", place, true);
    return () => window.removeEventListener("scroll", place, true);
  }, [view, isShown, from, state]);

  function insert({ id, name }: Person) {
    if (!view || !mention) return;
    const node = schema.nodes.mention.create({ id, text: `@${name}` });
    const tr = view.state.tr.replaceWith(mention.from, mention.to, [node, schema.text(" ")]);
    view.dispatch(tr.scrollIntoView());
  }

  return {
    activeId: isShown ? rowId(listId, matches[index].id) : undefined,
    /** Returns whether the key was for the list. */
    onKey({ key, ctrlKey }: KeyboardEvent) {
      // Ctrl+Tab goes to the next tab.
      if (!isShown || (key === "Tab" && ctrlKey)) return false;
      if (key === "ArrowDown") select((index + 1) % matches.length);
      else if (key === "ArrowUp") select((index - 1 + matches.length) % matches.length);
      else if (key === "Enter" || key === "Tab") insert(matches[index]);
      else if (key === "Escape") setClosed(from);
      else return false;
      return true;
    },
    list: isShown && (
      <div
        ref={raise}
        popover="manual"
        id={listId}
        className="mentions choices"
        role="listbox"
        aria-label="People"
        style={style}
        onMouseDown={(event) => event.preventDefault()}
      >
        {matches.map((person, row) => (
          <div
            key={person.id}
            id={rowId(listId, person.id)}
            className="choice"
            role="option"
            aria-selected={row === index}
            onClick={() => insert(person)}
            onPointerMove={(event) => isRealMove(event.nativeEvent) && select(row)}
          >
            <Avatar person={person} />
            <span>{person.name}</span>
          </div>
        ))}
      </div>
    ),
  };
}

function choose(
  query: string,
  saved: Person[],
  found: { query: string; people: Person[] } | undefined,
) {
  const isFound = finder(query.trim());
  const known = saved.filter(({ name }) => isFound(name));
  const ids = new Set(known.map(({ id }) => id));
  // Jira also finds people by their address. For a longer text, the former answer is only a guess.
  const others = (found?.people ?? []).filter(
    ({ id, name }) => !ids.has(id) && (found!.query === query || isFound(name)),
  );
  return [...known, ...others].slice(0, MOST_ROWS);
}
