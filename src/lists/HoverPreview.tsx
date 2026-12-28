import type { Issue } from "../backend";
import { useHover } from "../shared/hover";
import { IssuePreview } from "../shared/IssuePreview";

const DELAY = 500;

/** Previews the issue whose summary the mouse rests on. The other fields have tooltips. */
export function HoverPreview({ issues, openId }: { issues: Issue[]; openId: string | undefined }) {
  const row = useHover(".page .row .summary", DELAY)?.closest("[data-issue]");
  const id = row?.getAttribute("data-issue");
  const issue = id && id !== openId && issues.find((issue) => issue.id === id);
  return issue ? <IssuePreview issue={issue} findAnchor={() => row!} /> : null;
}
