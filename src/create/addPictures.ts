import type { Edit, IssueDetails } from "../backend";
import { isSame } from "../editor/document";
import { placeholder, replaceWaiting, waitingPictures } from "../editor/pictures";
import type { Uploads } from "../issue/uploads";
import { findPicture } from "../issue/usePictures";
import { withText } from "../issue/useText";
import type { Drafts } from "../shared/drafts";
import type { AdfNode } from "../shared/RichText";
import { saveEdit } from "../shared/saved";
import { withoutPictures } from "./check";

interface Places {
  account: string;
  drafts: Drafts;
  uploads: Uploads;
}

/**
 * Brings the pictures of a new issue to Jira, which has its description without them. Until they
 * are there, `text` is an unfinished description like any other, so nothing gets lost when that
 * fails or the app is closed. Resolves once it is saved, to what does the rest and says whether it
 * worked. To nothing when the text cannot become an unfinished description.
 */
export async function addPictures(
  { account, drafts, uploads }: Places,
  issue: IssueDetails,
  text: AdfNode,
  files: ReadonlyMap<string, File>,
) {
  const { id } = issue;
  const names = [...new Set(waitingPictures(text))];
  // What Jira got, so that a change of someone else since then is not overwritten.
  const before: Edit = { field: "description", value: withoutPictures(text) };
  const current = () => drafts.state(id, "description").draft;

  await drafts.read(id, "description");
  const known = current();
  if (known === undefined) return;
  if (known) {
    // The user has found a lost issue on their own and is writing its description already.
    const content = [...(known.document?.content ?? []), ...names.map(placeholder)];
    drafts.change(id, "description", { ...known, ...withText({ ...text, content }) });
  } else drafts.change(id, "description", { ...withText(text), before });
  await drafts.flush();
  for (const name of names) {
    const file = files.get(name);
    if (file) uploads.addPicture(issue, file, name);
  }

  return async function finish() {
    if (!(await uploads.settled(id, names))) return false;
    const found = new Map<string, AdfNode>();
    await Promise.all(
      names.map(async (name) => {
        const { node } = await findPicture(uploads, account, id, name, files.get(name));
        if (node) found.set(name, node);
      }),
    );
    if (found.size < names.length) return false;
    const finished = (text: AdfNode) =>
      replaceWaiting(text, (name) => found.get(name) ?? placeholder(name));
    const value = finished(text);
    /** An open editor can have put in the pictures itself. */
    const isUnchanged = () => {
      const document = current()?.document;
      return Boolean(document && isSame(finished(document), value));
    };
    // The user has discarded the text or goes on with it, and then saves it as well.
    if (!isUnchanged()) return current() !== undefined;
    const edit: Edit = { field: "description", value };
    let hasFailed = false;
    // Does nothing when the user is saving the same text at this moment.
    await drafts.send(id, "description", async () => {
      try {
        await saveEdit(account, id, edit, before);
      } catch {
        hasFailed = true;
        return false;
      }
      const left = isUnchanged() ? null : current();
      drafts.change(id, "description", left ? { ...left, before: edit } : null);
      return true;
    });
    return !hasFailed;
  };
}
