import type { Attachment } from "../backend";
import type { AdfNode } from "./RichText";
import { attachmentLink } from "./urls";

const withMediaId = (id: unknown, attachments: Attachment[]) =>
  attachments.find(({ mediaId }) => mediaId !== null && mediaId === id);

/** The attachment that a file in a text is, if that is certain. */
export function fileIn({ attrs }: AdfNode, attachments: Attachment[]) {
  const { id, alt } = attrs ?? {};
  const known = withMediaId(id, attachments);
  if (known) return known;
  const withName = attachments.filter(({ name }) => name === alt);
  // Without an ID to compare, the name is enough when only one has it.
  return withName.length === 1 && withName[0].mediaId === null ? withName[0] : undefined;
}

/** Whether a text shows an attachment or links to it. "possible" when Fettle cannot tell. */
export function findUse(
  node: AdfNode,
  attachment: Attachment,
  attachments: Attachment[],
  site: string | null,
): "certain" | "possible" | undefined {
  const { type, attrs, marks = [], content = [] } = node;
  const urls = [attrs?.url, ...marks.map((mark) => mark.attrs?.href)];
  const isLinked = urls.some(
    (url) => site && typeof url === "string" && attachmentLink(url, site) === attachment.id,
  );
  if (isLinked) return "certain";
  if ((type === "media" || type === "mediaInline") && !attrs?.url) {
    const known = withMediaId(attrs?.id, attachments);
    if (known) return known.id === attachment.id ? "certain" : undefined;
    // A name is no proof, and the text can call the file something else.
    return attachment.mediaId === null ? "possible" : undefined;
  }
  const uses = content.map((child) => findUse(child, attachment, attachments, site));
  return uses.find((use) => use === "certain") ?? uses.find(Boolean);
}
