import { useState } from "react";
import type { Attachment } from "../backend";
import { CloseIcon, DownloadIcon } from "../shared/icons";
import type { ShownImage } from "../shared/Media";
import { Popover } from "../shared/Popover";
import { tip } from "../shared/Tooltip";
import "./ImageViewer.css";

interface Props {
  image: ShownImage;
  onSave: (attachment: Attachment) => void;
  onOpenInJira: () => void;
  onClose: () => void;
}

/** An image as large as the window. Esc or a click anywhere closes it. */
export function ImageViewer({ image, onSave, onOpenInJira, onClose }: Props) {
  const { url, name, attachment } = image;
  const [hasFailed, setFailed] = useState(false);
  return (
    <Popover
      label={name}
      className="viewer"
      size={{ width: 0, height: 0 }}
      onKeyDown={() => {}}
      onClose={onClose}
    >
      <header>
        {/* The first button gets the focus. */}
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
        <h2>{name}</h2>
        {attachment && (
          <button
            type="button"
            className="icon-button"
            aria-label="Save in Downloads"
            {...tip("Save in Downloads")}
            onClick={() => onSave(attachment)}
          >
            <DownloadIcon />
          </button>
        )}
      </header>
      {hasFailed ? (
        <p role="alert">
          Fettle cannot show this image.{" "}
          <button type="button" onClick={onOpenInJira}>
            Open in Jira
          </button>
        </p>
      ) : (
        <img src={url} alt={name} draggable={false} onClick={onClose} onError={() => setFailed(true)} />
      )}
    </Popover>
  );
}
