import { use, useState, useSyncExternalStore } from "react";
import { readIssue } from "../backend";
import { UploadsContext, type Upload } from "../issue/uploads";
import { useActions } from "../shared/actions";
import { useAccount } from "../shared/saved";

/** Says which files an earlier start of Fettle has not attached for certain, one at a time. */
export function LostUploads() {
  const uploads = use(UploadsContext);
  const lost = useSyncExternalStore(uploads.subscribe, uploads.current).filter(({ file }) => !file);
  const [upload] = lost;
  return upload && <Lost key={upload.id} upload={upload} count={lost.length} />;
}

function Lost({ upload, count }: { upload: Upload; count: number }) {
  const account = useAccount();
  const { id, issueId, issueKey, name, error } = upload;
  const uploads = use(UploadsContext);
  const { shell } = useActions();
  const [problem, setProblem] = useState<string>();

  async function open() {
    const issue = await readIssue(account, issueId);
    if (issue) shell.open(issue, true);
    else setProblem("The issue is not saved any more.");
  }

  return (
    <div className="rejected" role="alert">
      <p>
        <strong>
          {issueKey}: {name} {upload.unconfirmed ? "upload unconfirmed" : "not attached"}.
        </strong>{" "}
        {problem ?? error}
      </p>
      {count > 1 && <span className="muted">1 of {count}</span>}
      <button onClick={() => open().catch((error) => setProblem(String(error)))}>Open issue</button>
      <button onClick={() => uploads.dismiss(id)}>Dismiss</button>
    </div>
  );
}
