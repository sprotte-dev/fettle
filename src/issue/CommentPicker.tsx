import type { Comment } from "../backend";
import { Avatar } from "../shared/Avatar";
import { Picker } from "../shared/Picker";
import { toText } from "../shared/plainText";

interface Props {
  label: string;
  comments: Comment[];
  /** Shown when there are none. */
  empty: string;
  onChoose: (comment: Comment) => void;
  onClose: () => void;
}

/** Asks which comment the user means, the latest first. */
export function CommentPicker({ label, comments, empty, onChoose, onClose }: Props) {
  const choices = comments.map((comment) => {
    const { id, author, body } = comment;
    const hint = author?.name ?? "Unknown";
    return { id, label: toText(body), hint, icon: <Avatar person={author} />, value: comment };
  });
  return (
    <Picker
      label={label}
      width={440}
      choices={choices.reverse()}
      empty={empty}
      onChoose={onChoose}
      onClose={onClose}
    />
  );
}
