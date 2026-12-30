import type { Issue } from "../backend";
import { useHover } from "./hover";
import { IssuePreview, type Quote } from "./IssuePreview";

const DELAY = 500;

interface Props {
  issues: Issue[];
  openId: string | undefined;
  isBeside?: boolean;
  /** The comment that the row of the issue is about. */
  quoteFor?: (issue: Issue) => Quote | undefined;
}

/**
 * Previews the issue whose summary the mouse rests on, or what the inbox says about it. The other
 * fields have tooltips.
 */
export function HoverPreview({ issues, openId, isBeside, quoteFor }: Props) {
  const element = useHover(".page [data-issue] :is(.summary, .what)", DELAY)?.closest(
    "[data-issue]",
  );
  const id = element?.getAttribute("data-issue");
  const issue = id && id !== openId && issues.find((issue) => issue.id === id);
  return issue ? (
    <IssuePreview
      issue={issue}
      quote={quoteFor?.(issue)}
      findAnchor={() => element!}
      isBeside={isBeside}
    />
  ) : null;
}
