import { useState } from "react";
import { imageUrl, openAttachment, openInJira, saveAttachment, type Attachment } from "../backend";
import { useActions } from "../shared/actions";
import type { ShownImage } from "../shared/Media";

/** What the user can do with the files of an issue. */
export function useFiles(issueId: string, showImage: (image: ShownImage) => void) {
  const { shell } = useActions();
  /** The IDs of files that are on their way to this Mac. A second click must not open them twice. */
  const [loading, setLoading] = useState<string[]>([]);

  /** `work` returns what to tell the user. */
  async function run({ id }: Attachment, work: () => Promise<string | undefined>) {
    if (loading.includes(id)) return;
    setLoading((ids) => [...ids, id]);
    try {
      const done = await work();
      if (done !== undefined) shell.tell(Promise.resolve(), done);
    } finally {
      setLoading((ids) => ids.filter((other) => other !== id));
    }
  }

  function openFile(attachment: Attachment) {
    const { id, name, isImage } = attachment;
    if (isImage) {
      return showImage({ url: imageUrl(issueId, { attachment: id }), name, attachment });
    }
    const opening = run(attachment, async () =>
      (await openAttachment(issueId, id))
        ? undefined
        : `${name} could be a program, so Fettle only shows it in the Finder`,
    );
    shell.tell(opening);
  }

  const saveFile = (attachment: Attachment) =>
    shell.tell(
      run(attachment, async () => `Saved ${await saveAttachment(issueId, attachment.id)} in Downloads`),
    );

  return {
    loading,
    openFile,
    saveFile,
    openInJira: () => shell.tell(openInJira(issueId)),
  };
}
