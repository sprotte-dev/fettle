import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { openReport, readDiagnostics } from "../backend";
import { Popover } from "../shared/Popover";
import { Problem } from "../shared/Problem";
import "../shared/Sheet.css";
import "./setup.css";

/** Works without anything else of the window, because that can be what has failed. */
export function ReportButton() {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Report a problem
      </button>
      {isOpen && createPortal(<ReportDialog onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

/** Shows what the user can copy into a report. Only they can send it. */
export function ReportDialog({ onClose }: { onClose: () => void }) {
  const [diagnostics, setDiagnostics] = useState<string>();
  const [error, setError] = useState<string>();
  const [isCopied, setCopied] = useState(false);

  useEffect(() => {
    readDiagnostics().then(setDiagnostics, (error) => setError(String(error)));
  }, []);

  async function run(action: () => Promise<void>) {
    setError(undefined);
    setCopied(false);
    try {
      await action();
    } catch (error) {
      setError(String(error));
    }
  }

  async function copy() {
    await navigator.clipboard.writeText(diagnostics!);
    setCopied(true);
  }

  return (
    <Popover label="Report a problem" className="sheet report" onClose={onClose}>
      <div className="question">
        <h1>Report a problem</h1>
        <p>
          Copy the diagnostics, open the form on GitHub and paste them there. Fettle sends nothing
          on its own.
        </p>
        <p>
          Everyone can read a report. The diagnostics contain no login, names, issues or texts, so
          leave these out of your description and your screenshots too.
        </p>
        <textarea
          readOnly
          aria-label="Diagnostics"
          aria-busy={diagnostics === undefined && error === undefined}
          wrap="off"
          spellCheck={false}
          value={diagnostics ?? ""}
        />
        <Problem text={error} />
        <div className="buttons">
          <span role="status">{isCopied && "Copied"}</span>
          <button type="button" disabled={diagnostics === undefined} onClick={() => run(copy)}>
            Copy diagnostics
          </button>
          <button type="button" className="primary" onClick={() => run(openReport)}>
            Open GitHub
          </button>
        </div>
      </div>
    </Popover>
  );
}
