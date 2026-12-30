import { useState } from "react";
import { imageUrl, type Attachment } from "../backend";
import { useAccount } from "../shared/saved";
import { fullDate, shortDate } from "../shared/dates";
import { CloseIcon, DownloadIcon, FileIcon, LoadingIcon } from "../shared/icons";
import { MenuItems } from "../shared/Menu";
import type { Anchor } from "../shared/Popover";
import { fileSize } from "../shared/text";
import { tip } from "../shared/Tooltip";
import { useUploads, type Upload, type Uploads } from "./uploads";
import "./Attachments.css";

/** More would push the comments out of sight. */
const FEW = 6;

interface Props {
  issueId: string;
  attachments: Attachment[];
  /** The IDs of those that are being downloaded. */
  loading: string[];
  onShow: (attachment: Attachment) => void;
  onOpen: (attachment: Attachment) => void;
  onSave: (attachment: Attachment) => void;
}

/** The files of the issue, the newest first, below those that are still on their way to Jira. */
export function Attachments({ issueId, attachments, loading, onShow, onOpen, onSave }: Props) {
  const account = useAccount();
  const { uploads, shown: sending } = useUploads(issueId);
  const [showsAll, setShowsAll] = useState(false);
  const [menu, setMenu] = useState<{ id: string; anchor: Anchor }>();
  // A sync can remove the file while its menu is open.
  const marked = attachments.find(({ id }) => id === menu?.id);
  if (attachments.length === 0 && sending.length === 0) return null;

  const newest = [...attachments].sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
  const shown = showsAll ? newest : newest.slice(0, FEW);
  return (
    <section className="content-section files" aria-label="Attachments">
      <h2>
        Attachments <span className="muted">{attachments.length || ""}</span>
      </h2>
      <ul>
        {sending.map((upload) => (
          <UploadRow key={upload.id} upload={upload} uploads={uploads} />
        ))}
        {shown.map((attachment) => {
          const { id, name, size, author, created } = attachment;
          const isLoading = loading.includes(id);
          return (
            <li key={id}>
              <button
                type="button"
                className="content-row"
                aria-busy={isLoading}
                onClick={() => onShow(attachment)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ id, anchor: { x: event.clientX, y: event.clientY } });
                }}
              >
                <span className="thumbnail">
                  {isLoading ? (
                    <LoadingIcon />
                  ) : attachment.isImage ? (
                    <Thumbnail url={imageUrl(account, issueId, { attachment: id, small: "" })} />
                  ) : (
                    <FileIcon />
                  )}
                </span>
                <span className="name">{name}</span>{" "}
                <span className="muted" {...tip(fullDate(created))}>
                  {[fileSize(size), author, shortDate(created)].filter(Boolean).join(" · ")}
                </span>
              </button>
              <button
                type="button"
                className="icon-button quiet"
                aria-label={`Save ${name} in Downloads`}
                {...tip("Save in Downloads")}
                onClick={() => onSave(attachment)}
              >
                <DownloadIcon />
              </button>
            </li>
          );
        })}
      </ul>
      {newest.length > shown.length && (
        <button type="button" className="more" onClick={() => setShowsAll(true)}>
          Show all {newest.length} attachments
        </button>
      )}
      {menu && marked && (
        <MenuItems
          name={marked.name}
          anchor={menu.anchor}
          items={[
            { name: "Show", run: () => onShow(marked) },
            { name: "Open in default app", run: () => onOpen(marked) },
            { name: "Save in Downloads", run: () => onSave(marked) },
          ]}
          onClose={() => setMenu(undefined)}
        />
      )}
    </section>
  );
}

/** Jira has no small version of every image. */
function Thumbnail({ url }: { url: string }) {
  const [hasFailed, setFailed] = useState(false);
  if (hasFailed) return <FileIcon />;
  return <img src={url} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />;
}

function UploadRow({ upload, uploads }: { upload: Upload; uploads: Uploads }) {
  const { id, file, name, share, error } = upload;
  const hasFailed = error !== undefined;
  return (
    <li>
      <div className="content-row">
        <span className="thumbnail">{hasFailed ? <FileIcon /> : <LoadingIcon />}</span>
        <span className="name">{name}</span>
        {!hasFailed && (
          <progress aria-label={`Attaching ${name}`} value={share}>
            {Math.round(share * 100)} %
          </progress>
        )}
      </div>
      {hasFailed && (
        <>
          {file && (
            <button type="button" onClick={() => uploads.retry(id)}>
              Try again
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={`Dismiss ${name}`}
            {...tip("Dismiss")}
            onClick={() => uploads.dismiss(id)}
          >
            <CloseIcon />
          </button>
          <p role="alert">
            {upload.unconfirmed ? "Upload unconfirmed" : "Not attached"}: {error}
          </p>
        </>
      )}
    </li>
  );
}
