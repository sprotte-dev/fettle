import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { imageUrl, type Attachment, type Preview } from "../backend";
import { CloseIcon, DownloadIcon, ExternalIcon, LoadingIcon } from "../shared/icons";
import type { ShownImage } from "../shared/Media";
import { Popover } from "../shared/Popover";
import { useAccount } from "../shared/saved";
import { fileSize } from "../shared/text";
import { tip } from "../shared/Tooltip";
import { csvRows } from "./csv";
import { colorJson } from "./json";
import { usePreview } from "./usePreview";
import "./FileViewer.css";

/** More at once would take long to appear. */
const LETTERS = 100_000;
const CELLS = 10_000;
/** A file with more is no real table. */
const COLUMNS = 1000;

/** Longer Markdown stays plain text, because it only appears as a whole. */
const LONGEST_MARKDOWN = 500_000;
const MarkdownText = lazy(() => import("./MarkdownText"));

interface Actions {
  onOpen: (attachment: Attachment) => void;
  onSave: (attachment: Attachment) => void;
}

interface Props extends Actions {
  issueId: string;
  file: ShownImage | Attachment;
  onOpenInJira: () => void;
  onClose: () => void;
}

/** A file as large as the window. */
export function FileViewer({ file, issueId, onOpenInJira, ...props }: Props) {
  return "url" in file ? (
    <ImageViewer {...props} image={file} onOpenInJira={onOpenInJira} />
  ) : (
    <AttachmentViewer {...props} attachment={file} issueId={issueId} />
  );
}

interface FrameProps extends Actions {
  name: string;
  /** What can be opened and saved at the top. */
  attachment: Attachment | undefined;
  onClose: () => void;
  children: ReactNode;
}

function Frame({ name, attachment, onOpen, onSave, onClose, children }: FrameProps) {
  return (
    <Popover label={name} className="viewer" onClose={onClose}>
      <header>
        {/* The first button gets the focus. */}
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
        <h2>{name}</h2>
        {attachment && (
          <>
            <button
              type="button"
              className="icon-button"
              aria-label="Open in default app"
              {...tip("Open in default app")}
              onClick={() => onOpen(attachment)}
            >
              <ExternalIcon />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Save in Downloads"
              {...tip("Save in Downloads")}
              onClick={() => onSave(attachment)}
            >
              <DownloadIcon />
            </button>
          </>
        )}
      </header>
      {children}
    </Popover>
  );
}

interface ImageProps extends Actions {
  image: ShownImage;
  onOpenInJira: () => void;
  onClose: () => void;
}

/** Esc or a click anywhere closes it. */
function ImageViewer({ image, onOpenInJira, ...props }: ImageProps) {
  const { url, name, attachment } = image;
  const [hasFailed, setFailed] = useState(false);
  return (
    <Frame {...props} name={name} attachment={attachment}>
      {hasFailed ? (
        <p role="alert">
          Fettle cannot show this image.{" "}
          <button type="button" onClick={onOpenInJira}>
            Open in Jira
          </button>
        </p>
      ) : (
        <img
          src={url}
          alt={name}
          draggable={false}
          onClick={props.onClose}
          onError={() => setFailed(true)}
        />
      )}
    </Frame>
  );
}

interface AttachmentProps extends Actions {
  issueId: string;
  attachment: Attachment;
  onClose: () => void;
}

function AttachmentViewer({ issueId, attachment, ...props }: AttachmentProps) {
  const { preview, error, retry } = usePreview(issueId, attachment);
  const isShown = preview?.kind === "pdf" || preview?.kind === "text";

  function content() {
    if (error !== undefined) {
      return (
        <p role="alert">
          The file could not be loaded: {error}{" "}
          <button type="button" onClick={retry}>
            Try again
          </button>
        </p>
      );
    }
    if (!preview) return <Loading />;
    if (isShown) return <Content issueId={issueId} attachment={attachment} preview={preview} />;
    return (
      <div className="no-preview">
        <p>
          {preview.kind === "tooLarge"
            ? `This file is too large for a preview (${fileSize(attachment.size)}).`
            : "Fettle has no preview for this kind of file."}
        </p>
        <button type="button" onClick={() => props.onSave(attachment)}>
          Save in Downloads
        </button>
        <button type="button" onClick={() => props.onOpen(attachment)}>
          Open in default app
        </button>
      </div>
    );
  }
  return (
    // Until the file is there, saving would download it a second time.
    <Frame {...props} name={attachment.name} attachment={isShown ? attachment : undefined}>
      {content()}
    </Frame>
  );
}

const Loading = () => (
  <p>
    <LoadingIcon />
  </p>
);

interface ContentProps {
  issueId: string;
  attachment: Attachment;
  preview: Preview;
}

function Content({ issueId, attachment: { id, name }, preview }: ContentProps) {
  const account = useAccount();
  if (preview.kind !== "text") {
    return <iframe src={imageUrl(account, issueId, { attachment: id })} title={name} />;
  }
  const { text } = preview;
  if (text.trim() === "") return <p>This file is empty.</p>;
  if (/\.csv$/i.test(name)) return <Table text={text} />;
  if (/\.tsv$/i.test(name)) return <Table text={text} separator={"\t"} />;
  if (/\.(json|jsonl|geojson)$/i.test(name)) return <Text text={text} color={colorJson} />;
  if (/\.(md|markdown)$/i.test(name) && text.length <= LONGEST_MARKDOWN) {
    return (
      <Suspense fallback={<Loading />}>
        <Page>
          <MarkdownText text={text} />
        </Page>
      </Suspense>
    );
  }
  return <Text text={text} />;
}

interface TextProps {
  text: string;
  color?: (text: string) => ReactNode;
}

function Text({ text, color }: TextProps) {
  const [count, setCount] = useState(LETTERS);
  const shown = useMemo(() => {
    const start = text.slice(0, count);
    return color ? color(start) : start;
  }, [text, count, color]);
  return (
    <Page onMore={count < text.length ? () => setCount(count + LETTERS) : undefined}>
      <pre>{shown}</pre>
    </Page>
  );
}

/** The first row has the names of the columns. */
function Table({ text, separator }: { text: string; separator?: string }) {
  const [pages, setPages] = useState(1);
  const { names, rows, hasMore, isTable } = useMemo(() => {
    const [names = []] = csvRows(text, 1, separator);
    const count = pages * Math.max(20, Math.min(500, Math.floor(CELLS / names.length)));
    // One more shows whether there are others.
    const all = csvRows(text, count + 2, separator);
    return {
      names,
      rows: all.slice(1, count + 1),
      hasMore: all.length > count + 1,
      isTable: all.every(
        (row) => row.length <= COLUMNS && row.every((cell) => cell.length <= LETTERS),
      ),
    };
  }, [text, separator, pages]);
  if (!isTable) return <Text text={text} />;

  return (
    <Page onMore={hasMore ? () => setPages(pages + 1) : undefined}>
      <table>
        <thead>
          <tr>
            {names.map((name, index) => (
              <th key={index}>{name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, index) => (
                <td key={index}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Page>
  );
}

/** `onMore` is missing when everything is there. */
function Page({ onMore, children }: { onMore?: (() => void) | undefined; children: ReactNode }) {
  return (
    // With the focus, the arrow keys scroll it.
    <div ref={focus} className="file-page" tabIndex={-1}>
      {children}
      {onMore && (
        <button type="button" onClick={onMore}>
          Show more
        </button>
      )}
    </div>
  );
}

const focus = (page: HTMLElement | null) => page?.focus();
