import { useEffect, useEffectEvent, useRef, useState, type DragEvent } from "react";
import { filesIn, mayHavePictures, takesPictures } from "../editor/pictures";
import { useActions } from "../shared/actions";
import { TEXT_FIELDS } from "../shared/keys";
import { isDialogOpen } from "../shared/Popover";
import { PASTED_IMAGE } from "./uploads";

const hasFiles = ({ types }: DataTransfer) => types.includes("Files");

/**
 * Receives files that the user drops on the page of an issue or pastes while it is open. In a split
 * view, the half with the keys gets what is pasted. Spread `page` on the page, and cover it while
 * `isOver`. A text that can have pictures is not covered and takes them itself.
 */
export function useIncomingFiles(onFiles: (files: File[], hasFolder: boolean) => void) {
  const [isOver, setOver] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { isActive } = useActions().shell;

  const onPaste = useEffectEvent((event: ClipboardEvent) => {
    const { clipboardData, target, defaultPrevented } = event;
    if (!clipboardData || defaultPrevented || isDialogOpen() || !isActive()) return;
    const text = clipboardData.getData("text/plain");
    if (text && target instanceof Element && target.closest(TEXT_FIELDS)) return;
    const { files, hasFolder } = filesIn(clipboardData);
    if (files.length === 0 && !hasFolder) return;
    // Copied text can bring a picture of itself along. The Finder brings the name of the file.
    const isPicture = files.every(({ name }) => name === PASTED_IMAGE) && !hasFolder;
    if (text && text !== PASTED_IMAGE && isPicture) return;
    event.preventDefault();
    onFiles(files, hasFolder);
  });
  useEffect(() => {
    const listen = (event: ClipboardEvent) => onPaste(event);
    window.addEventListener("paste", listen);
    return () => window.removeEventListener("paste", listen);
  }, []);

  const page = {
    onDragOver(event: DragEvent) {
      clearTimeout(leaving.current);
      if (!hasFiles(event.dataTransfer) || isDialogOpen()) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setOver(!mayHavePictures(event.dataTransfer) || !takesPictures(elementBelow(event)));
    },
    onDragLeave() {
      clearTimeout(leaving.current);
      // Also happens between two elements of the page, but then the next event follows at once.
      leaving.current = setTimeout(() => setOver(false), 100);
    },
    onDrop(event: DragEvent) {
      setOver(false);
      if (event.defaultPrevented || !hasFiles(event.dataTransfer) || isDialogOpen()) return;
      event.preventDefault();
      const { files, hasFolder } = filesIn(event.dataTransfer);
      onFiles(files, hasFolder);
    },
  };
  return { isOver, page };
}

const elementBelow = ({ clientX, clientY }: DragEvent) =>
  document.elementsFromPoint(clientX, clientY).find((element) => !element.matches(".drop-cover"));

/** A file that is dropped anywhere else would replace the whole window. */
export function useDropGuard() {
  useEffect(() => {
    const guard = (event: globalThis.DragEvent) => {
      if (event.defaultPrevented || !event.dataTransfer || !hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);
}
