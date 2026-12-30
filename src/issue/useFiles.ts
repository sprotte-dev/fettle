import { useState } from "react";
import { imageUrl, openAttachment, openInJira, saveAttachment, type Attachment } from "../backend";
import { useAccount } from "../shared/saved";
import { useActions } from "../shared/actions";
import type { ShownImage } from "../shared/Media";
import { FILE_MANAGER } from "../shared/system";

export function useFiles(issueId: string, showImage: (image: ShownImage) => void) {
  const account = useAccount();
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
      return showImage({ url: imageUrl(account, issueId, { attachment: id }), name, attachment });
    }
    const opening = run(attachment, async () =>
      (await openAttachment(account, issueId, id))
        ? undefined
        : `${name} could be a program, so Fettle only shows it in ${FILE_MANAGER}`,
    );
    shell.tell(opening);
  }

  const saveFile = (attachment: Attachment) =>
    shell.tell(
      run(
        attachment,
        async () => `Saved ${await saveAttachment(account, issueId, attachment.id)} in Downloads`,
      ),
    );

  return {
    loading,
    openFile,
    saveFile,
    openInJira: () => shell.tell(openInJira(issueId)),
  };
}
