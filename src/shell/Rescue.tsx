// What the window shows instead of a part that has failed. Without it, React would remove everything.
import { Component, use, useEffect, useRef, useState, type ReactNode } from "react";
import type { WindowError } from "../backend";
import { ReportButton } from "../setup/Report";
import { ACTIONS, actionKey, useActions } from "../shared/actions";
import { UnfinishedContext } from "../shared/drafts";
import { logError } from "../shared/errors";
import { hasNoFocus } from "../shared/keys";
import { Message } from "../shared/Page";
import { MemoryContext } from "../shared/saved";
import { IssueNote, ListNote, type IssueNoteProps } from "./Elsewhere";

interface Props {
  /** What the log calls it. */
  part: WindowError["part"];
  /** What the children show. Something else gets a chance of its own. */
  subject?: string;
  fallback: (retry: () => void) => ReactNode;
  children: ReactNode;
}

/** Only tries again when the user asks or goes on to something else, so an error never repeats itself. */
export function Rescue(props: Props) {
  const unfinished = use(UnfinishedContext);
  const memory = use(MemoryContext);
  function onError(error: unknown) {
    logError(props.part, error);
    void unfinished.flush();
    // Otherwise, coming back would fail with the same content, even if it is fine by now.
    memory.lists.clear();
  }
  // The filter or the place could be the cause as well.
  return <Boundary {...props} onError={onError} onRetry={() => memory.places.clear()} />;
}

interface BoundaryProps extends Props {
  onError: (error: unknown) => void;
  onRetry: () => void;
}

interface State {
  hasFailed: boolean;
  /** What has failed. */
  subject?: string;
}

class Boundary extends Component<BoundaryProps, State> {
  state: State = { hasFailed: false };

  static getDerivedStateFromError(): State {
    return { hasFailed: true, subject: undefined };
  }

  static getDerivedStateFromProps({ subject }: Props, state: State): State | null {
    if (!state.hasFailed || state.subject === subject) return null;
    // Right after the error, the subject is not known yet.
    return { hasFailed: state.subject === undefined, subject };
  }

  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  private readonly retry = () => {
    this.props.onRetry();
    this.setState({ hasFailed: false });
  };

  render() {
    const { fallback, children } = this.props;
    return this.state.hasFailed ? fallback(this.retry) : children;
  }
}

const TEXT = "This is an error in Fettle. The rest still works, and unsent texts are kept.";

interface PageProps {
  name: string;
  isMine: boolean;
  onRetry: () => void;
}

export function BrokenPage({ name, isMine, onRetry }: PageProps) {
  const { shell } = useActions();
  return (
    <ListNote name={name}>
      <Message title={`${name} could not be shown`} text={TEXT}>
        <Retry canFocus={shell.isActive} onClick={onRetry} />
        {!isMine && <GoToMine />}
        <ReportButton />
      </Message>
    </ListNote>
  );
}

interface IssueProps extends Omit<IssueNoteProps, "children"> {
  onRetry: () => void;
}

export function BrokenIssue({ onRetry, ...note }: IssueProps) {
  const { shell } = useActions();
  return (
    <IssueNote {...note}>
      {(key) => (
        <Message title={`${key} could not be shown`} text={TEXT}>
          <Retry canFocus={shell.isActive} onClick={onRetry} />
          {note.isAlone ? (
            <GoToMine />
          ) : (
            <button type="button" onClick={shell.closeIssue}>
              Close
            </button>
          )}
          <ReportButton />
        </Message>
      )}
    </IssueNote>
  );
}

interface WindowProps {
  onRetry: () => void;
  /** Missing without an account. */
  onMine?: () => void;
}

export function BrokenWindow({ onRetry, onMine }: WindowProps) {
  return (
    <main className="login-page">
      <div className="drag-region" data-tauri-drag-region />
      <Message
        title="Something in Fettle went wrong"
        text="This is an error in Fettle. Unsent texts and changes are kept."
      >
        <Retry onClick={onRetry} />
        {onMine && (
          <button type="button" onClick={onMine}>
            {ACTIONS.mine.name}
          </button>
        )}
        <Reload />
        <ReportButton />
      </Message>
    </main>
  );
}

/** Takes the focus from what has failed, but not from anything else. */
function Retry({ canFocus, onClick }: { canFocus?: () => boolean; onClick: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (hasNoFocus() && canFocus?.() !== false) button.current?.focus();
  }, [canFocus]);
  return (
    <button ref={button} type="button" data-retry onClick={onClick}>
      Try again
    </button>
  );
}

function GoToMine() {
  const actions = useActions();
  return (
    <button type="button" onClick={() => actions.run("mine")}>
      {ACTIONS.mine.name} <kbd>{actionKey(ACTIONS.mine)}</kbd>
    </button>
  );
}

/** Starts the window from the beginning, as after a restart. */
function Reload() {
  const unfinished = use(UnfinishedContext);
  const [error, setError] = useState<string>();
  async function reload() {
    setError(undefined);
    // Saving can take a while, and going on meanwhile could lose something new.
    document.body.toggleAttribute("inert", true);
    try {
      await unfinished.flushAll();
      location.reload();
    } catch (error) {
      document.body.toggleAttribute("inert", false);
      setError(String(error));
    }
  }
  return (
    <>
      <button type="button" onClick={reload}>
        Reload Fettle
      </button>
      {error !== undefined && <p role="alert">{error}</p>}
    </>
  );
}
