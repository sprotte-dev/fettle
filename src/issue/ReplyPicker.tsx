import type { Comment } from "../backend";
import { Avatar } from "../shared/Avatar";
import { Picker, type Choice } from "../shared/Picker";
import { toText } from "../shared/plainText";
import { threadIdOf } from "./threads";

interface Props {
  comments: Comment[];
  /** Called with the ID of the thread. */
  onChoose: (threadId: string) => void;
  onClose: () => void;
}

/** Asks which comment to reply to, the latest first. */
export function ReplyPicker({ comments, onChoose, onClose }: Props) {
  const choices = comments.flatMap((comment): Choice<string>[] => {
    const threadId = threadIdOf(comment);
    if (threadId === undefined) return [];
    const { id, author, body } = comment;
    const hint = author?.name ?? "Unknown";
    const icon = <Avatar person={author} />;
    return [{ id, label: toText(body), hint, icon, value: threadId }];
  });
  return (
    <Picker
      label="Reply to"
      width={440}
      choices={choices.reverse()}
      empty="No comments"
      onChoose={onChoose}
      onClose={onClose}
    />
  );
}
