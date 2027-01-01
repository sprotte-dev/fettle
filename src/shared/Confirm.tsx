import { useState } from "react";
import { Popover } from "./Popover";
import "./Sheet.css";

interface Props {
  title: string;
  /** Tells what it is about from others with the same name. */
  about?: string;
  text: string;
  /** Says what happens, like "Delete". */
  action: string;
  /** The dialog shows why it has failed. */
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}

/** Asks before something that cannot be taken back. */
export function Confirm({ title, about, text, action, onConfirm, onClose }: Props) {
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function confirm() {
    setBusy(true);
    setError(undefined);
    try {
      await onConfirm();
      onClose();
    } catch (error) {
      setError(String(error));
      setBusy(false);
    }
  }

  return (
    <Popover label={title} className="sheet" onClose={() => !isBusy && onClose()}>
      <div className="question">
        <h1>{title}</h1>
        {about && <p className="muted">{about}</p>}
        <p>{text}</p>
        {error !== undefined && (
          <p className="problem" role="alert">
            {error}
          </p>
        )}
        <div className="buttons">
          <button type="button" disabled={isBusy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={isBusy} onClick={confirm}>
            {action}
          </button>
        </div>
      </div>
    </Popover>
  );
}
