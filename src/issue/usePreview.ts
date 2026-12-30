import { useEffect, useState } from "react";
import { previewAttachment, type Attachment, type Preview } from "../backend";
import { useAccount } from "../shared/saved";

/** How the window can show a file that is not an image. */
export function usePreview(issueId: string, { id }: Attachment) {
  const account = useAccount();
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState<string>();
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    previewAttachment(account, issueId, id).then(
      (preview) => isCurrent && setPreview(preview),
      (error) => isCurrent && setError(String(error)),
    );
    return () => {
      isCurrent = false;
    };
  }, [account, issueId, id, tries]);

  function retry() {
    setError(undefined);
    setTries((tries) => tries + 1);
  }
  return { preview, error, retry };
}
