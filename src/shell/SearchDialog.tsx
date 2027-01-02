import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import {
  checkQuery,
  findInJira,
  openIssue,
  readIssue,
  searchIssues,
  type Issue,
  type ProjectChoice,
} from "../backend";
import { IssueList, type IssueGroup } from "../lists/IssueList";
import { actionKey, useActions, type Action } from "../shared/actions";
import { isForTab } from "../shared/keys";
import { Palette, rowId } from "../shared/Palette";
import { useAccount, useSaved } from "../shared/saved";
import { asOtherSite, findQuery, findTarget, leadsTo } from "../shared/urls";
import { SHORTEST_QUERY, useJira } from "../shared/useJira";

/** More would push the issues out of sight. */
const MOST_ACTIONS = 5;
const NO_ISSUES: Issue[] = [];

interface Props {
  /** Everything the user can do, whether it is allowed right now or not. */
  actions: Action[];
  /** Every project of the site. */
  projects: ProjectChoice[] | undefined;
  /** Its address. */
  site: string | null;
  onClose: () => void;
}

/**
 * Finds issues and, once something is typed, actions. What is saved comes first. The answer of Jira
 * takes longer and goes below it, so that nothing moves.
 */
export function SearchDialog({ actions, projects = [], site, onClose }: Props) {
  const account = useAccount();
  const listId = useId();
  const window = useActions();
  const context = useSyncExternalStore(window.subscribe, window.current);
  const [query, setQuery] = useState("");
  /** Without an ID, whatever comes first is selected. */
  const [selection, setSelection] = useState<{ index: number; id?: string }>({ index: 0 });
  const [shown, setShown] = useState<{ query: string; issues: Issue[] }>();
  const { opening, openWhenReady, cancelOpening } = useOpening(run);

  const { key, ...target } = findTarget(query, projects, site);
  const pasted = findQuery(query, site);
  // The query of a link to this site can contain a link to another one.
  const elsewhere = pasted && !asOtherSite(query, site) ? undefined : target.elsewhere;
  const jql = elsewhere ? undefined : pasted;
  // Nothing contains a whole link.
  const isOnlyLink = elsewhere !== undefined || (jql !== undefined && !key);
  const text = key && query.includes("://") ? key : isOnlyLink ? "" : query.trim();
  const { value: found, error } = useSaved({
    key: query,
    read: async () => ({ query, issues: isOnlyLink ? [] : await searchIssues(account, text) }),
    isAffected: ({ issues }) => issues.length > 0,
  });
  const jira = useJira(text, (text) => findInJira(account, text));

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
        const act = action.prepare?.(context);
        const { name, id = name } = action;
        const choose = (inTab: boolean) => run(() => act?.(inTab));
        return act ? [{ id, name, key: actionKey(action), choose }] : [];
      })
      .slice(0, MOST_ACTIONS);
    // `run` does the same in every render.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [actions, context, query]);
  const choices: typeof matches = [];
  if (elsewhere) {
    choices.push({
      id: "elsewhere",
      name: "Open link in browser",
      key: undefined,
      choose: () => run(() => window.shell.tell(openUrl(elsewhere.url))),
    });
  }
  if (jql) {
    choices.push({
      id: "query",
      name: `Search with JQL: ${jql}`,
      key: undefined,
      // After an error, the list behind the dialog stays.
      choose: (inTab) =>
        void openWhenReady("the search", async () => {
          await checkQuery(account, jql);
          return () => window.shell.showList({ kind: "query", id: jql }, inTab);
        }),
    });
  }
  if (key) {
    const choice = {
      id: "key",
      name: `Open ${key}`,
      key: undefined,
      choose: (inTab: boolean) => void openFromJira(key, inTab),
    };
    // The address of an issue ends with its key. A search can also name the issue next to it.
    const path = URL.parse(query)?.pathname.toUpperCase().replace(/\/$/, "");
    if (path?.endsWith(`/${key}`)) choices.unshift(choice);
    else choices.push(choice);
  }
  choices.push(...matches);

  const saved = error === undefined && shown ? shown.issues : NO_ISSUES;
  const more = useMemo(() => {
    const known = new Set(saved.map(({ id }) => id));
    return jira?.found?.filter(({ id }) => !known.has(id)) ?? NO_ISSUES;
  }, [saved, jira]);
  const groups = useMemo(() => {
    const groups: IssueGroup[] = [{ key: "saved", issues: saved }];
    if (more.length > 0) groups.push({ key: "jira", title: "More from Jira", issues: more });
    return groups;
  }, [saved, more]);

  const issueAt = (index: number) => saved[index] ?? more[index - saved.length];
  const idAt = (index: number) => choices[index]?.id ?? issueAt(index - choices.length)?.id;
  const count = choices.length + saved.length + more.length;
  // The results can change while the user is choosing.
  let index = Math.min(selection.index, count - 1);
  if (selection.id !== undefined && idAt(index) !== selection.id) {
    const moved = Array.from({ length: count }, (_, index) => idAt(index)).indexOf(selection.id);
    if (moved >= 0) index = moved;
  }
  const choice = choices[index];
  const issue = choice ? undefined : issueAt(index - choices.length);
  const choicesId = `${listId}-actions`;

  // The last results stay until the next ones are there, so that the list does not flicker.
  if (found && found !== shown) {
    setShown(found);
    // The same search again must not put another issue under the user's finger.
    if (found.query === shown?.query && count > 0) setSelection({ index, id: idAt(index) });
  }

  function changeQuery(query: string) {
    setQuery(query);
    setSelection({ index: 0 });
    cancelOpening();
    const list = document.getElementById(listId);
    if (list) list.scrollTop = 0;
  }

  /** The dialog has to be gone before something else can take the focus. */
  function run(act: () => void) {
    flushSync(onClose);
    act();
  }

  function show(issue: Issue, inTab: boolean) {
    if (inTab) window.shell.openInTab(issue);
    else window.shell.open(issue, true);
  }

  const openFromJira = (key: string, inTab: boolean) =>
    openWhenReady(key, async () => {
      const issue = await readIssue(account, await openIssue(account, key));
      if (!issue) throw `${key} is no longer saved. Try again.`;
      return () => show(issue, inTab);
    });

  function openResult(issue: Issue, inTab: boolean) {
    if (more.includes(issue)) return openFromJira(issue.key, inTab);
    // The results may still belong to what was typed before.
    if (shown?.query === query) run(() => show(issue, inTab));
  }

  const isSearched = text.length < SHORTEST_QUERY || jira?.found !== undefined;
  return (
    <Palette
      label="Search"
      placeholder="Search issues and actions"
      query={query}
      onQuery={changeQuery}
      listId={choices.length > 0 ? `${choicesId} ${listId}` : listId}
      activeId={choice ? rowId(choicesId, choice.id) : issue && rowId(listId, issue.id)}
      index={index}
      count={count}
      onSelect={(index) => setSelection({ index, id: idAt(index) })}
      onEnter={(inTab) => {
        if (choice) choice.choose(inTab);
        else if (issue) void openResult(issue, inTab);
      }}
      onClose={onClose}
    >
      <div className="results">
        {choices.length > 0 && (
          <div id={choicesId} className="choices" role="listbox" aria-label="Actions">
            {choices.map((other) => (
              <div
                key={other.id}
                id={rowId(choicesId, other.id)}
                className="choice"
                role="option"
                aria-selected={other === choice}
                onClick={(event) => other.choose(isForTab(event))}
              >
                <span>{other.name}</span>
                {other.key && <kbd className="muted">{other.key}</kbd>}
              </div>
            ))}
          </div>
        )}
        {error !== undefined && <p role="alert">The search failed: {error}</p>}
        {error === undefined && shown && count === 0 ? (
          <p className="muted">{isSearched ? "Nothing matches" : "No saved issue matches"}</p>
        ) : (
          <IssueList
            id={listId}
            label="Search results"
            groups={groups}
            selected={issue}
            onOpen={openResult}
          />
        )}
        {opening ? (
          <p className="jira-state" role={opening.error ? "alert" : "status"}>
            {opening.error ?? `Opening ${opening.name}`}
          </p>
        ) : elsewhere ? (
          <p className="jira-state muted" role="status">
            {leadsTo(elsewhere)}
          </p>
        ) : (
          text.length >= SHORTEST_QUERY && (
            <p className="jira-state muted" role="status">
              {jira?.error !== undefined
                ? `All of Jira is not available: ${jira.error}`
                : jira
                  ? `${more.length || "Nothing"} more in all of Jira`
                  : "Searching all of Jira"}
            </p>
          )
        )}
      </div>
    </Palette>
  );
}

/** Opens what has to come from Jira first. */
function useOpening(run: (act: () => void) => void) {
  const [opening, setOpening] = useState<{ name: string; error?: string }>();
  /** The one the user is still waiting for. */
  const awaited = useRef<{ name: string }>(undefined);
  useEffect(
    () => () => {
      awaited.current = undefined;
    },
    [],
  );

  /** `prepare` asks Jira and returns what to do then. */
  async function openWhenReady(name: string, prepare: () => Promise<() => void>) {
    if (awaited.current?.name === name) return;
    const request = { name };
    awaited.current = request;
    setOpening(request);
    try {
      const open = await prepare();
      if (awaited.current === request) run(open);
    } catch (error) {
      if (awaited.current !== request) return;
      awaited.current = undefined;
      setOpening({ name, error: String(error) });
    }
  }

  function cancelOpening() {
    awaited.current = undefined;
    setOpening(undefined);
  }

  return { opening, openWhenReady, cancelOpening };
}
