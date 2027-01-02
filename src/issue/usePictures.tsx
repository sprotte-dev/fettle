import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { findAttachedPicture, imageUrl, type IssueDetails } from "../backend";
import {
  isPicture,
  PLACEHOLDER,
  pictureName,
  placeholder,
  toMedia,
  waitingPictures,
  type Pictures,
} from "../editor/pictures";
import { FileIcon } from "../shared/icons";
import { RichText, type AdfNode } from "../shared/RichText";
import { useAccount } from "../shared/saved";
import { UploadsContext, useUploads, type Upload, type Uploads } from "./uploads";

export const NO_PLACE =
  "Customers may be able to see this project, so Fettle puts no new pictures into its texts.";
const NOT_THERE = "Jira does not have the file. Remove the picture and add it again.";
const NO_ID =
  "The file is attached to the issue, but Jira does not tell Fettle how a text can show it.";
const NO_SIZE = "The file is attached to the issue, but Fettle cannot read it as a picture.";

/** What looking for an attached picture has led to. */
interface Result {
  node?: AdfNode;
  error?: string;
}

/** Finds out how a text can show an attached picture. `file` saves loading it again. */
export async function findPicture(
  uploads: Uploads,
  account: string,
  issueId: string,
  name: string,
  file: File | undefined,
): Promise<Result> {
  try {
    const found = await findAttachedPicture(account, issueId, name);
    // Nobody has to look for the file any more.
    uploads.forgetLost(issueId, name);
    if (!found) return { error: NOT_THERE };
    if (found.mediaId === null) return { error: NO_ID };
    const size = await sizeOf(file ?? imageUrl(account, issueId, { attachment: found.id }));
    return size ? { node: toMedia(name, found.mediaId, size) } : { error: NO_SIZE };
  } catch (error) {
    return { error: String(error) };
  }
}

/**
 * Attaches the pictures that the user puts into a text of an issue, and finds out how the text can
 * show them. That also works for a text from an earlier start of the app, by the name of the file.
 * Give the component another key for another issue.
 */
export function usePictures(issue: IssueDetails, text: AdfNode | null) {
  const { id: issueId, hasCustomers } = issue;
  const account = useAccount();
  const uploads = use(UploadsContext);
  /** Those that were added here, so that they are on the screen at once. */
  const [files] = useState(() => new Map<string, File>());
  const [results, setResults] = useState<ReadonlyMap<string, Result>>(new Map());
  const searching = useRef(new Set<string>());
  // Nobody has checked what customers see of a picture. In doubt, the project has some.
  const isAllowed = hasCustomers === false;

  function keep(name: string, result: Result | undefined) {
    setResults((results) => {
      const others = new Map(results);
      others.delete(name);
      return result ? others.set(name, result) : others;
    });
  }

  const names = useMemo(() => [...new Set(waitingPictures(text))], [text]);
  // A long text would be too slow to draw again for every step of the progress.
  useSyncExternalStore(uploads.subscribe, () =>
    names.map((name) => uploadState(uploads.named(issueId, name))).join("\n"),
  );
  const waiting = names.map((name) => {
    if (!isAllowed) return { name, error: NO_PLACE };
    const { id, error, file } = uploads.named(issueId, name) ?? {};
    if (id === undefined || !file) {
      return {
        name,
        error: results.get(name)?.error,
        isSought: !results.has(name),
        retry: () => keep(name, undefined),
      };
    }
    // The user may have been at another issue since then.
    files.set(name, file);
    return { name, error, retry: () => uploads.retry(id), forget: () => uploads.dismiss(id) };
  });
  const sought = waiting
    .filter(({ isSought }) => isSought)
    .map(({ name }) => name)
    .join("\n");
  useEffect(() => {
    for (const name of sought.split("\n")) {
      if (!name || searching.current.has(name)) continue;
      searching.current.add(name);
      void findPicture(uploads, account, issueId, name, files.get(name)).then((result) => {
        searching.current.delete(name);
        keep(name, result);
      });
    }
    // Everything else stays the same for an issue.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [sought]);

  const finish = useCallback(
    (node: AdfNode) =>
      isAllowed && node.type === PLACEHOLDER ? results.get(pictureName(node))?.node : undefined,
    [isAllowed, results],
  );

  function add(added: File[]) {
    const images = added.filter(isPicture);
    if (!isAllowed || images.length === 0) return [];
    uploads.add(
      issue,
      added.filter((file) => !isPicture(file)),
    );
    return uploads.addPictures(issue, images).map((name, index) => {
      files.set(name, images[index]);
      return placeholder(name);
    });
  }

  const failed = waiting.filter(({ error }) => error !== undefined);
  const count = waiting.length - failed.length;
  const pictures: Pictures = {
    isAllowed,
    add,
    finish,
    show: (node) => (
      <AddedPicture issueId={issueId} node={node} file={files.get(pictureName(node))} />
    ),
    report: ({ remove, focus }) => (
      <>
        {failed.map(({ name, error, retry, forget }) => (
          <PictureProblem
            key={name}
            name={name}
            error={error}
            onRetry={
              retry &&
              (() => {
                // The button goes away.
                focus();
                retry();
              })
            }
            onRemove={() => {
              remove(name);
              forget?.();
              focus();
            }}
          />
        ))}
        {count > 0 && (
          <p className="muted" role="status">
            You can send this text when {count === 1 ? "its picture is" : "its pictures are"}{" "}
            attached
          </p>
        )}
      </>
    ),
  };
  return { pictures, isWaiting: names.length > 0 };
}

const uploadState = (upload: Upload | undefined) => upload && `${upload.id} ${upload.error}`;

/** `undefined` when it is no picture that the window can show. */
async function sizeOf(source: File | string) {
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    return width > 0 && height > 0 ? { width, height } : undefined;
  } catch {
    return;
  } finally {
    if (url !== source) URL.revokeObjectURL(url);
  }
}

interface ProblemProps {
  name: string;
  error: string | undefined;
  onRetry?: () => void;
  onRemove: () => void;
}

export function PictureProblem({ name, error, onRetry, onRemove }: ProblemProps) {
  return (
    <p role="alert">
      {name} is not in the text yet: {error}{" "}
      {onRetry && (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      )}
      <button type="button" onClick={onRemove}>
        Remove picture
      </button>
    </p>
  );
}

function AddedPicture(props: { issueId: string; node: AdfNode; file: File | undefined }) {
  const { issueId, node, file } = props;
  const name = pictureName(node);
  const isWaiting = node.type === PLACEHOLDER;
  const upload = useUploads(issueId).shown.find((upload) => upload.name === name);

  if (!file && !isWaiting) return <RichText node={node} />;
  return (
    <LocalPicture name={name} file={file} isBusy={isWaiting}>
      {isWaiting && upload && upload.error === undefined && (
        <progress aria-label={`Attaching ${name}`} value={upload.share} />
      )}
    </LocalPicture>
  );
}

interface LocalProps {
  name: string;
  /** Without it, only the name is there. */
  file: File | undefined;
  isBusy?: boolean;
  children?: ReactNode;
}

/** A picture that is still in this window. */
export function LocalPicture({ name, file, isBusy, children }: LocalProps) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <figure className="added-picture" aria-busy={isBusy}>
      {url ? (
        <img src={url} alt={name} draggable={false} />
      ) : (
        <span className="muted">
          <FileIcon /> {name}
        </span>
      )}
      {children}
    </figure>
  );
}
