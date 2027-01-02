import type { Edit, IssueDetails } from "../backend";
import { replaceWaiting, waitingPictures } from "../editor/pictures";
import type { Uploads } from "../issue/uploads";
import { findPicture } from "../issue/usePictures";
import { withText } from "../issue/useText";
import type { Drafts } from "../shared/drafts";
import type { AdfNode } from "../shared/RichText";
import { saveEdit } from "../shared/saved";

interface Places {
  account: string;
  drafts: Drafts;
  uploads: Uploads;
}

/**
 * Brings the pictures of a new issue to Jira, which has its description without them. Until they
 * are there, `text` is an unfinished description like any other, so nothing gets lost when that
 * fails or the app is closed. Resolves once it is saved, to what does the rest and says whether it
 * worked.
 */
export async function addPictures(
  { account, drafts, uploads }: Places,
  issue: IssueDetails,
  text: AdfNode,
  files: ReadonlyMap<string, File>,
) {
  const { id } = issue;
  const names = [...new Set(waitingPictures(text))];
  const before: Edit = { field: "description", value: issue.description };
  const draft = { ...withText(text), before };
  const current = () => drafts.state(id, "description").draft;

  await drafts.read(id, "description");
  drafts.change(id, "description", draft);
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
    // The user has discarded the text or goes on with it, and then saves it as well.
    if (current() !== draft) return current() !== undefined;
    const edit: Edit = {
      field: "description",
      value: replaceWaiting(text, (name) => found.get(name)!),
    };
    return drafts.send(id, "description", async () => {
      try {
        await saveEdit(account, id, edit, before);
      } catch {
        return false;
      }
      const left = current();
      drafts.change(id, "description", left && left !== draft ? { ...left, before: edit } : null);
      return true;
    });
  };
}
