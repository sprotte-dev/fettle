import { openUrl } from "@tauri-apps/plugin-opener";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { checkQuery } from "../backend";
import { ACTIONS, isActionKey, useActions } from "../shared/actions";
import { GrowingTextarea } from "../shared/GrowingTextarea";
import { isComposing } from "../shared/keys";
import { useAccount } from "../shared/saved";
import { tip } from "../shared/Tooltip";
import { asOtherSite, findQuery, leadsTo } from "../shared/urls";
import "./QueryBar.css";

interface Props {
  /** The query whose issues are on the screen. Empty before the first one. */
  jql: string;
  /** The issue that is open next to the list. */
  openId: string | undefined;
  /** What the user is writing. */
  text: string;
  onChange: (text: string) => void;
  /** Why the last sync could not load the issues again. */
  syncError: string | undefined;
  /** Called when the user is done with the text field. */
  onLeave: () => void;
  /** Missing when there is nothing to save, or the user has changed the text. */
  onSave: (() => void) | undefined;
  textField: RefObject<HTMLTextAreaElement | null>;
  /** The address of the Jira site. */
  site: string | null;
}

/** Asks Jira before another query replaces the list, so that the last issues stay after an error. */
export function QueryBar({
  jql,
  openId,
  text,
  onChange,
  syncError,
  onSave,
  textField,
  ...props
}: Props) {
  const account = useAccount();
  const errorId = useId();
  const { shell } = useActions();
  const [refusal, setRefusal] = useState<string>();
  /** The text that the user wanted to run last. */
  const [tried, setTried] = useState<string>();
  const [isChecking, setChecking] = useState(false);
  /** What Jira has not answered yet. An answer to anything else comes too late. */
  const awaited = useRef<{ query: string }>(undefined);
  function wait(request: { query: string } | undefined) {
    awaited.current = request;
    setChecking(request !== undefined);
  }
  const other = asOtherSite(text, props.site);
  const elsewhere = tried === text ? other : undefined;
  const error = elsewhere ? leadsTo(elsewhere) : (refusal ?? syncError);

  useEffect(
    () => () => {
      awaited.current = undefined;
    },
    [],
  );
  // Another list would close what the user has just opened.
  useEffect(() => {
    if (openId === undefined) return;
    awaited.current = undefined;
    setChecking(false);
  }, [openId]);
  useLayoutEffect(() => {
    if (!jql && shell.isActive()) textField.current?.focus();
  }, [jql, shell, textField]);

  async function run() {
    setTried(text);
    if (other) return;
    const query = findQuery(text, props.site) ?? text.trim();
    if (!query || awaited.current?.query === query) return;
    onChange(query);
    const request = { query };
    wait(request);
    const refusal = await checkQuery(account, query).then(() => undefined, String);
    if (awaited.current !== request) return;
    wait(undefined);
    setRefusal(refusal);
    if (refusal !== undefined) return;
    if (query === jql) props.onLeave();
    else shell.runQuery(query);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (isComposing(event.nativeEvent)) return;
    const isEnter = event.key === "Enter" && !event.shiftKey;
    if (!isEnter && !isActionKey(event, "close")) return;
    event.preventDefault();
    // Otherwise the window would handle the same key again.
    event.stopPropagation();
    if (isEnter) return void run();
    // When there are no issues, there is no list to take the focus.
    textField.current?.blur();
    props.onLeave();
  }

  return (
    <div className="query-bar">
      <GrowingTextarea
        ref={textField}
        aria-label="JQL query"
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : errorId}
        placeholder="project = TEA AND resolved >= -7d ORDER BY resolved"
        spellCheck={false}
        value={text}
        onChange={(event) => {
          wait(undefined);
          onChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      {isChecking ? (
        <span className="muted" role="status">
          Asking Jira
        </span>
      ) : onSave ? (
        <button type="button" {...tip(ACTIONS.saveFilter.name, "saveFilter")} onClick={onSave}>
          Save
        </button>
      ) : (
        ![jql, ""].includes(text.trim()) && (
          <button type="button" onClick={run}>
            Run
          </button>
        )
      )}
      {error !== undefined && (
        <p id={errorId} role="alert">
          {error}
          {elsewhere && (
            <button type="button" onClick={() => shell.tell(openUrl(elsewhere.url))}>
              Open link in browser
            </button>
          )}
        </p>
      )}
    </div>
  );
}
