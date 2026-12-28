import { useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { searchIssues, type Issue } from "../backend";
import { IssueList } from "../lists/IssueList";
import { actionKey, useActions, type Action } from "../shared/actions";
import { Palette, rowId } from "../shared/Palette";
import { useSaved } from "../shared/saved";

/** More would push the issues out of sight. */
const MOST_ACTIONS = 5;

interface Props {
  /** Everything the user can do, whether it is allowed right now or not. */
  actions: Action[];
  onClose: () => void;
}

/** Finds issues and, once something is typed, actions. */
export function SearchDialog({ actions, onClose }: Props) {
  const listId = useId();
  const window = useActions();
  const [context] = useState(() => window.context());
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [shown, setShown] = useState<{ query: string; issues: Issue[] }>();
  const { value: found, error } = useSaved({
    key: query,
    read: async () => ({ query, issues: await searchIssues(query) }),
    isAffected: ({ issues }) => issues.length > 0,
  });
  // The last results stay until the next ones are there, so that the list does not flicker.
  if (found && found !== shown) setShown(found);

  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    // Any other match would mostly get in the way of the issues.
    const isFound = (name: string) => {
      const starts = name.toLowerCase().split(" ");
      return words.every((word) => starts.some((start) => start.startsWith(word)));
    };
    return actions
      .filter(({ name, isKeyOnly }) => !isKeyOnly && isFound(name))
      .flatMap((action) => {
        const run = action.prepare?.(context);
        return run ? [{ name: action.name, key: actionKey(action), run }] : [];
      })
      .slice(0, MOST_ACTIONS);
  }, [actions, context, query]);
  const groups = useMemo(() => [{ issues: shown?.issues ?? [] }], [shown]);

  const count = matches.length + (shown?.issues.length ?? 0);
  // The results can shrink when the issues change.
  const index = Math.min(selectedIndex, count - 1);
  const action = matches[index];
  const issue = action ? undefined : shown?.issues[index - matches.length];
  const actionsId = `${listId}-actions`;

  function changeQuery(query: string) {
    setQuery(query);
    setSelectedIndex(0);
    const list = document.getElementById(listId);
    if (list) list.scrollTop = 0;
  }

  /** The dialog has to be gone before something else can take the focus. */
  function run(act: () => void) {
    flushSync(onClose);
    act();
  }

  function openResult(issue: Issue) {
    // The results may still belong to what was typed before.
    if (shown?.query === query) run(() => window.shell.open(issue, true));
  }

  return (
    <Palette
      label="Search"
      placeholder="Search issues and actions"
      query={query}
      onQuery={changeQuery}
      listId={matches.length > 0 ? `${actionsId} ${listId}` : listId}
      activeId={action ? rowId(actionsId, action.name) : issue && rowId(listId, issue.id)}
      index={index}
      count={count}
      onSelect={setSelectedIndex}
      onEnter={() => {
        if (action) run(action.run);
        else if (issue) openResult(issue);
      }}
      onClose={onClose}
    >
      <div className="results">
        {matches.length > 0 && (
          <div id={actionsId} className="choices" role="listbox" aria-label="Actions">
            {matches.map((match) => (
              <div
                key={match.name}
                id={rowId(actionsId, match.name)}
                className="choice"
                role="option"
                aria-selected={match === action}
                onClick={() => run(match.run)}
              >
                <span>{match.name}</span>
                {match.key && <kbd className="muted">{match.key}</kbd>}
              </div>
            ))}
          </div>
        )}
        {error !== undefined ? (
          <p role="alert">The search failed: {error}</p>
        ) : shown?.issues.length === 0 && matches.length === 0 ? (
          <p className="muted">Nothing matches</p>
        ) : (
          <IssueList
            id={listId}
            label="Search results"
            groups={groups}
            selected={issue}
            onOpen={openResult}
          />
        )}
      </div>
    </Palette>
  );
}
