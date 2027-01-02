import { useState, type FormEvent } from "react";
import { addWebLink, type Issue } from "../backend";
import { useChoosing } from "../shared/pickers";
import { Popover } from "../shared/Popover";
import { announce, useAccount } from "../shared/saved";
import { typedUrl } from "../shared/urls";

/** Jira takes no longer titles. */
const LONGEST_TITLE = 255;

interface Props {
  issue: Issue;
  onClose: () => void;
}

/** Asks for a link to another website. Its title does not come from there, see `WebLinks`. */
export function AddWebLink({ issue, onClose }: Props) {
  const account = useAccount();
  const { error, isBusy, run, setError, clearError } = useChoosing(onClose);
  const [address, setAddress] = useState("");
  const [title, setTitle] = useState("");
  /** Stays the same when the user tries again. */
  const [mark] = useState(() => crypto.getRandomValues(new Uint32Array(4)).join("-"));
  const [isSent, setIsSent] = useState(false);
  const [isCorrected, setIsCorrected] = useState(false);
  const typed = address.trim();

  function edited() {
    clearError();
    setIsCorrected(isSent);
  }

  function add(event: FormEvent) {
    event.preventDefault();
    if (!typed) return;
    const url = typedUrl(typed);
    if (!url?.startsWith("http")) return setError("This is not the address of a website.");
    const link = { mark, url, title: title.trim() || url.slice(0, LONGEST_TITLE), isCorrected };
    setIsSent(true);
    void run(async () => {
      await addWebLink(account, issue.id, link);
      await announce(account, { issues: [issue.id], lists: [], projects: false });
    });
  }

  return (
    <Popover
      label={`Add a web link to ${issue.key}`}
      className="sheet"
      isForm
      onClose={() => !isBusy && onClose()}
    >
      <form className="question" onSubmit={add}>
        <h1>Add a web link to {issue.key}</h1>
        <div className="field">
          <label htmlFor="address">Address</label>
          <input
            id="address"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://"
            readOnly={isBusy}
            value={address}
            onChange={(event) => {
              setAddress(event.target.value);
              edited();
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="title">Title (optional)</label>
          <input
            id="title"
            autoComplete="off"
            maxLength={LONGEST_TITLE}
            readOnly={isBusy}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              edited();
            }}
          />
        </div>
        {error !== undefined && (
          <p className="problem" role="alert">
            {error}
          </p>
        )}
        <div className="buttons">
          <button type="button" disabled={isBusy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" aria-disabled={isBusy || !typed}>
            Add link
          </button>
        </div>
      </form>
    </Popover>
  );
}
