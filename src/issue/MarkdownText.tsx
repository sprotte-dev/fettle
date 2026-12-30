import { useMemo } from "react";
import { RichText } from "../shared/RichText";
import { fromMarkdown } from "./markdown";

/** On its own, so that only those who need it load the parser. */
export default function MarkdownText({ text }: { text: string }) {
  const node = useMemo(() => fromMarkdown(text), [text]);
  if (!node) return <pre>{text}</pre>;
  return (
    <div className="rich-text">
      <RichText node={node} />
    </div>
  );
}
