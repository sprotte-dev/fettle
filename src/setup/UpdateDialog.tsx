import { use, useEffect, useRef, useState } from "react";
import { downloadUpdate, installUpdate, openDownloads, type NewVersion } from "../backend";
import { UnfinishedContext } from "../shared/drafts";
import { Popover } from "../shared/Popover";
import "../shared/Sheet.css";
import "./setup.css";

interface Props {
  found: NewVersion;
  onClose: () => void;
}

/** Says what is new and installs it when the user wants that. */
export function UpdateDialog({ found, onClose }: Props) {
  const unfinished = use(UnfinishedContext);
  const [percentage, setPercentage] = useState<number>();
  const [isRestarting, setRestarting] = useState(false);
  const [error, setError] = useState<string>();
  /** Whether installing it by hand could still work. */
  const [isStuck, setStuck] = useState(false);
  const isOpen = useRef(true);
  const isBusy = percentage !== undefined;

  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  async function update() {
    if (isBusy) return;
    setError(undefined);
    setStuck(false);
    setPercentage(0);
    let isLoading = true;
    try {
      // The last message can arrive after the answer.
      await downloadUpdate(found.version, (percentage) => isLoading && setPercentage(percentage));
      isLoading = false;
      setPercentage(100);
      // Closing the dialog during the download means "not now".
      if (!isOpen.current) return;
      setRestarting(true);
      await unfinished.flushAll();
      if (!isOpen.current) return;
      await installUpdate(found.version).catch((error) => {
        setStuck(true);
        throw error;
      });
    } catch (error) {
      isLoading = false;
      setError(String(error));
      setPercentage(undefined);
      setRestarting(false);
    }
  }

  return (
    <Popover label="New version" className="sheet" onClose={() => !isRestarting && onClose()}>
      <div className="question">
        <h1>Fettle {found.version}</h1>
        <Notes text={found.notes} />
        {error !== undefined && (
          <p className="problem" role="alert">
            {error}
          </p>
        )}
        {isStuck && (
          <p>
            <button type="button" className="link" onClick={openDownloads}>
              Download it yourself
            </button>
          </p>
        )}
        {isBusy && (
          <div className="update-progress">
            <progress aria-label="Downloading" value={percentage} max={100} />
            <span>
              {!isRestarting && `${percentage} %`}
              <span role="status">{isRestarting && "Restarting"}</span>
            </span>
          </div>
        )}
        <div className="buttons">
          <button type="button" disabled={isRestarting} onClick={onClose}>
            Not now
          </button>
          <button type="button" className="primary" aria-disabled={isBusy} onClick={update}>
            Update and restart
          </button>
        </div>
      </div>
    </Popover>
  );
}

function Notes({ text }: { text: string }) {
  // Texts that were edited on GitHub have the line ends of Windows.
  const blocks = text
    .replaceAll("\r\n", "\n")
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean);
  return (
    <div className="notes">
      {blocks.map((block, index) =>
        block.startsWith("- ") ? (
          <ul key={index}>
            {block
              .split(/^- /m)
              .slice(1)
              .map((item, index) => (
                <li key={index}>{item}</li>
              ))}
          </ul>
        ) : (
          <p key={index}>{block}</p>
        ),
      )}
    </div>
  );
}
