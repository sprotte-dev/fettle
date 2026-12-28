import type { Issue } from "../backend";
import { useHover } from "./hover";
import { IssuePreview } from "./IssuePreview";

const DELAY = 500;

interface Props {
  issues: Issue[];
  openId: string | undefined;
  isBeside?: boolean;
}

/** Previews the issue whose summary the mouse rests on. The other fields have tooltips. */
export function HoverPreview({ issues, openId, isBeside }: Props) {
  const element = useHover(".page [data-issue] .summary", DELAY)?.closest("[data-issue]");
  const id = element?.getAttribute("data-issue");
  const issue = id && id !== openId && issues.find((issue) => issue.id === id);
  return issue ? (
    <IssuePreview issue={issue} findAnchor={() => element!} isBeside={isBeside} />
  ) : null;
}
