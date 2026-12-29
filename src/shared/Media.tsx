import { createContext, use, useState, type CSSProperties } from "react";
import { imageUrl, type Attachment } from "../backend";
import { useAccount } from "./saved";
import { FileIcon } from "./icons";
import type { AdfNode } from "./RichText";
import { tip } from "./Tooltip";
import "./Media.css";

/** An image that is shown large. */
export interface ShownImage {
  url: string;
  name: string;
  attachment?: Attachment;
}

/** What the page of an issue does with the files in its texts. */
export interface Files {
  issueId: string;
  /** Missing until they are loaded. */
  attachments: Attachment[] | undefined;
  showImage: (image: ShownImage) => void;
  openFile: (attachment: Attachment) => void;
  openInJira: () => void;
}

/** Without it, texts only name their files. */
export const FilesContext = createContext<Files | undefined>(undefined);

/** Higher images would hide the text around them. A click shows them large. */
const HIGHEST = 420;
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|bmp|avif|heic)$/i;

/** A file in a text. The document only has the ID of a service that Fettle cannot ask. */
export function Media({ node }: { node: AdfNode }) {
  const account = useAccount();
  const files = use(FilesContext);
  const { id, alt, width, height } = node.attrs ?? {};
  const name = String(alt || "Attachment");
  if (!files) return <span className="muted">{name}</span>;

  const { issueId, attachments = [] } = files;
  const known = attachments.find(({ mediaId }) => mediaId !== null && mediaId === id);
  const withName = attachments.filter((attachment) => attachment.name === name);
  // Without an ID to compare, the name is enough to open a file when only one has it.
  const isCertain = withName.length === 1 && withName[0].mediaId === null;
  const file = known ?? (isCertain ? withName[0] : undefined);
  const isImage = file ? file.isImage : IMAGE_NAME.test(name) || Number(width) > 0;
  const url = imageUrl(account, issueId, { media: String(id), name });
  const image = { url, name: known?.name ?? name, attachment: known };

  if (isImage && node.type === "media") {
    return (
      <Picture key={url} files={files} image={image} size={[Number(width), Number(height)]} />
    );
  }
  const [open, hint] = isImage
    ? [() => files.showImage(image), "Show the image"]
    : file
      ? [() => files.openFile(file), "Open the file"]
      : [files.openInJira, "Open in Jira"];
  return <FileButton name={name} hint={hint} onClick={open} />;
}

function FileButton(props: { name: string; hint: string; onClick: () => void }) {
  const { name, hint, onClick } = props;
  return (
    <button
      type="button"
      className="file-button"
      {...tip(hint)}
      onClick={(event) => {
        // A click on the text around it starts editing.
        event.stopPropagation();
        onClick();
      }}
    >
      <FileIcon /> <span>{name}</span>
    </button>
  );
}

interface PictureProps {
  files: Files;
  image: ShownImage;
  size: [width: number, height: number];
}

/** Takes its space before it is loaded, and keeps it when the image is not available. */
function Picture({ files, image, size }: PictureProps) {
  const { attachments, showImage, openInJira } = files;
  const [isShown, setShown] = useState(false);
  /** The attachments with which it has failed. Other ones are worth another try. */
  const [failedWith, setFailedWith] = useState<Attachment[]>();
  const isMissing = failedWith !== undefined && !isShown;

  return (
    <button
      type="button"
      className="picture"
      style={space(size)}
      aria-label={isMissing ? `${image.name}, open in Jira` : `Show ${image.name}`}
      {...(isMissing && tip("Fettle cannot show this image. Open in Jira"))}
      onClick={(event) => {
        event.stopPropagation();
        if (isMissing) openInJira();
        else showImage(image);
      }}
    >
      {isMissing && (
        <span className="missing">
          <FileIcon /> <span>{image.name}</span>
        </span>
      )}
      {attachments && failedWith !== attachments && (
        <img
          src={image.url}
          alt=""
          loading="lazy"
          // Dropping it on the page would attach it again.
          draggable={false}
          onLoad={() => setShown(true)}
          onError={() => setFailedWith(attachments)}
        />
      )}
    </button>
  );
}

/** Files that were added without a text around them have no size. */
function space([width, height]: PictureProps["size"]): CSSProperties {
  if (!(width > 0 && height > 0)) return { width: 200, height: 140 };
  const scale = Math.min(1, HIGHEST / height);
  return { width: Math.round(width * scale), aspectRatio: `${width} / ${height}` };
}
