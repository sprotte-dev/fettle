import { use } from "react";
import {
  isPicture,
  pictureName,
  placeholder,
  waitingPictures,
  type Pictures,
} from "../editor/pictures";
import { LocalPicture, NO_PLACE, PictureProblem } from "../issue/usePictures";
import type { AdfNode } from "../shared/RichText";
import { NewIssueContext } from "./newIssue";

const GONE = "Fettle does not have the file any more. Remove the picture and add it again.";

/**
 * Keeps the pictures that the user puts into the description of a new issue until it exists, see
 * `addPictures`. `hasCustomers` is `undefined` until Fettle has asked Jira about the project. While
 * the text `isLocked`, nobody can remove what is missing, so nothing is.
 */
export function useNewPictures(
  text: AdfNode | null,
  hasCustomers: boolean | null | undefined,
  isLocked: boolean,
) {
  const newIssue = use(NewIssueContext);
  const isAllowed = hasCustomers === false;
  const isKnown = hasCustomers !== undefined && !isLocked;
  const names = isKnown ? [...new Set(waitingPictures(text))] : [];
  const missing = names.filter((name) => !isAllowed || !newIssue.pictures.has(name));
  const pictures: Pictures = {
    isAllowed,
    add: (files) =>
      isAllowed
        ? files.filter(isPicture).map((file) => placeholder(newIssue.addPicture(file)))
        : [],
    finish: () => undefined,
    show(node) {
      const name = pictureName(node);
      return <LocalPicture name={name} file={newIssue.pictures.get(name)} />;
    },
    report: ({ remove, focus }) =>
      missing.map((name) => (
        <PictureProblem
          key={name}
          name={name}
          error={isAllowed ? GONE : NO_PLACE}
          onRemove={() => {
            remove(name);
            focus();
          }}
        />
      )),
  };
  return { pictures, isMissing: missing.length > 0 };
}
