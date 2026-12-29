import { useState, type FormEvent } from "react";
import { Popover } from "./Popover";

interface Props {
  title: string;
  /** The name so far. */
  name?: string;
  /** Says what the button does with what is typed. */
  action: (typed: string) => string;
  /** Explains that. */
  note?: (typed: string) => string | undefined;
  /** Why the name cannot be used. */
  check?: (typed: string) => string | undefined;
  /** The dialog shows why it has failed. */
  onSave: (name: string) => Promise<unknown> | void;
  onClose: () => void;
}

/** Whether two names would be confused. */
export const isSameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Asks how something is called. */
export function NameDialog({ title, name = "", action, note, check, onSave, onClose }: Props) {
  const [text, setText] = useState(name);
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const typed = text.trim();
  const explanation = note?.(typed);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!typed || isBusy) return;
    const problem = check?.(typed);
    if (problem !== undefined) return setError(problem);
    setBusy(true);
    try {
      await onSave(typed);
      onClose();
    } catch (error) {
      setError(String(error));
      setBusy(false);
    }
  }

  return (
    <Popover label={title} className="sheet" isForm onClose={() => !isBusy && onClose()}>
      <form className="question" onSubmit={save}>
        <h1>{title}</h1>
        <div className="field">
          <label htmlFor="name">Name</label>
          <input
            id="name"
            autoComplete="off"
            spellCheck={false}
            readOnly={isBusy}
            value={text}
            onFocus={(event) => event.target.select()}
            onChange={(event) => {
              setText(event.target.value);
              setError(undefined);
            }}
          />
        </div>
        {error !== undefined && (
          <p className="problem" role="alert">
            {error}
          </p>
        )}
        {explanation && <p className="muted">{explanation}</p>}
        <div className="buttons">
          <button type="button" disabled={isBusy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" aria-disabled={isBusy || !typed}>
            {action(typed)}
          </button>
        </div>
      </form>
    </Popover>
  );
}
