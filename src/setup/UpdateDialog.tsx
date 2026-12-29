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
  const isOpen = useRef(true);
  const isBusy = percentage !== undefined;

  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  async function update() {
    setError(undefined);
    setPercentage(0);
    try {
      await downloadUpdate(setPercentage);
      // Closing the dialog during the download means "not now".
      if (!isOpen.current) return;
      setRestarting(true);
      await unfinished.flushAll();
      await installUpdate();
    } catch (error) {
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
          <>
            <p className="problem" role="alert">
              {error}
            </p>
            <p>
              <button type="button" className="link" onClick={openDownloads}>
                Download it yourself
              </button>
            </p>
          </>
        )}
        {isBusy && (
          <div className="update-progress">
            <progress aria-label="Downloading" value={percentage} max={100} />
            <span>{isRestarting ? "Restarting" : `${percentage} %`}</span>
          </div>
        )}
        <div className="buttons">
          <button type="button" disabled={isRestarting} onClick={onClose}>
            Not now
          </button>
          <button type="button" className="primary" disabled={isBusy} onClick={update}>
            Update and restart
          </button>
        </div>
      </div>
    </Popover>
  );
}

function Notes({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <div className="notes">
      {blocks.map((block, index) =>
        block.startsWith("- ") ? (
          <ul key={index}>
            {block.split(/^- /m).slice(1).map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : (
          <p key={index}>{block}</p>
        ),
      )}
    </div>
  );
}
