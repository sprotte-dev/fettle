import type { Attachment, Comment, IssueDetails } from "../backend";
import type { AdfNode } from "../shared/RichText";
import { findUse } from "../shared/textFiles";

/** The comments that are here. */
export interface LoadedComments {
  comments: Comment[];
  /** Whether Jira has no others. */
  isComplete: boolean;
}

/** Says where the issue uses a file, and what Fettle does not know about that. */
export function usesOf(
  attachment: Attachment,
  { description, content }: IssueDetails,
  { comments, isComplete }: LoadedComments,
  site: string | null,
) {
  const attachments = content?.attachments ?? [];
  const use = (text: AdfNode | null) => text && findUse(text, attachment, attachments, site);
  const longTexts = (content?.fields ?? []).flatMap(({ name, value }) =>
    value.kind === "longText" ? [{ name, text: value.content }] : [],
  );
  const texts = [{ name: "the description", text: description }, ...longTexts];
  const places = (wanted: "certain" | "possible") => {
    const names = texts.filter(({ text }) => use(text) === wanted).map(({ name }) => name);
    const count = comments.filter(({ body }) => use(body) === wanted).length;
    if (count > 0) names.push(count === 1 ? "a comment" : `${count} comments`);
    return new Intl.ListFormat("en-GB").format(names);
  };
  const certain = places("certain");
  const possible = places("possible");
  return [
    certain && `It is used in ${certain}, where it will be missing.`,
    possible && `It may be used in ${possible}.`,
    !isComplete && "Older comments are not loaded and may use it.",
  ]
    .filter(Boolean)
    .join(" ");
}
