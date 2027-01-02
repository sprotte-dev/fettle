// Pictures that the user puts into a text. This is always there, the editor itself is loaded later.
import type { ReactNode } from "react";
import type { AdfNode } from "../shared/RichText";

/**
 * Stands for a picture until Jira has the file. Only unfinished texts contain it, and Rust refuses
 * to send it, see `has_unfinished_picture`.
 */
export const PLACEHOLDER = "fettlePicture";

/** The same types as in `files.rs`, because the text has to show them later. */
const PICTURE = /^image\/(png|jpeg|gif|webp|bmp|avif|heic)$/;

export const isPicture = ({ type }: { type: string }) => PICTURE.test(type);

/** `name` is the one of the file, which no other file of the issue has. */
export const placeholder = (name: string): AdfNode => ({ type: PLACEHOLDER, attrs: { alt: name } });

/** What Jira gets. Without a size, it would leave the space empty. */
export const toMedia = (
  name: string,
  id: string,
  size: { width: number; height: number },
): AdfNode => ({
  type: "mediaSingle",
  attrs: { layout: "align-start" },
  content: [{ type: "media", attrs: { type: "file", id, collection: "", alt: name, ...size } }],
});

/** The name of the file, before and after it is attached. */
export const pictureName = (node: AdfNode) => String((node.content?.[0] ?? node).attrs?.alt);

/** The names of the pictures that a text still waits for. */
export function waitingPictures(node: AdfNode | null): string[] {
  if (!node) return [];
  if (node.type === PLACEHOLDER) return [pictureName(node)];
  return (node.content ?? []).flatMap(waitingPictures);
}

/** The same text with something else for every picture that it still waits for. */
export function replaceWaiting(node: AdfNode, replace: (name: string) => AdfNode): AdfNode {
  if (node.type === PLACEHOLDER) return replace(pictureName(node));
  const { content } = node;
  return content
    ? { ...node, content: content.map((child) => replaceWaiting(child, replace)) }
    : node;
}

/** What the editor needs to know to put pictures into a text. */
export interface Pictures {
  /** Whether this text can have new ones at all. */
  isAllowed: boolean;
  /**
   * Attaches pasted files and returns what goes into the text for them. Nothing when none of them
   * can be there, and then they are not attached either.
   */
  add: (files: File[]) => AdfNode[];
  /** What a placeholder becomes, once Jira has the file. Another function when that changes. */
  finish: (node: AdfNode) => AdfNode | undefined;
  /** Shows a picture that was added, also after it is finished. */
  show: (node: AdfNode) => ReactNode;
  /** Says below the text what it waits for. */
  report: (text: { remove: (name: string) => void; focus: () => void }) => ReactNode;
}

/** Whether files that are held above the window can be pictures. Not every system tells their type. */
export function mayHavePictures({ items }: DataTransfer) {
  const files = [...items].filter(({ kind }) => kind === "file");
  return files.length === 0 || files.some((file) => !file.type || isPicture(file));
}

/** Whether what is at this place belongs to a text that can have new pictures. */
export const takesPictures = (place: Element) => place.closest("[data-takes-pictures]") !== null;

/** Without folders, because reading them like a file fails or sends something nobody wants. */
export function filesIn({ items }: DataTransfer) {
  const all = [...items].filter(({ kind }) => kind === "file");
  const files = all
    .filter((item) => !item.webkitGetAsEntry?.()?.isDirectory)
    .flatMap((item) => item.getAsFile() ?? []);
  return { files, hasFolder: files.length < all.length };
}

/** The files that are pasted into a text. Copied text can bring a picture of itself along. */
export function pastedFiles(data: DataTransfer | null) {
  if (!data) return [];
  const { files, hasFolder } = filesIn(data);
  const text = data.getData("text/plain").normalize();
  // The Finder brings the names of the files.
  const names = files.map(({ name }) => name.normalize());
  const isText = text && text.split(/\r\n?|\n/).join("\n") !== names.join("\n");
  return hasFolder || isText ? [] : files;
}
