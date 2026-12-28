import { useEffect, useEffectEvent, useState, type CSSProperties } from "react";
import type { Issue } from "../backend";
import { RichText } from "./RichText";
import { shortDay } from "./dates";
import { beside, nextTo } from "./Popover";
import { StatusIcon } from "./StatusIcon";
import { useIssue } from "./useIssue";
import "./IssuePreview.css";

/** The rest of a long description is one key away. */
const SIZE = { width: 400, height: 280 };

interface Props {
  issue: Issue;
  /** Finds what the card belongs to. Called again whenever that may have moved. */
  findAnchor: () => Element | null;
  /** Leaves what is above and below the anchor in sight. */
  isBeside?: boolean;
}

/** What a row or card has no space for. It never takes the focus. */
export function IssuePreview({ issue, findAnchor, isBeside }: Props) {
  const { details, isLoading } = useIssue(issue.id);
  const [style, setStyle] = useState<CSSProperties>();

  const place = useEffectEvent(() => {
    const anchor = findAnchor();
    if (!anchor) return;
    const next = (isBeside ? beside : nextTo)(anchor, SIZE);
    setStyle((style) => (JSON.stringify(style) === JSON.stringify(next) ? style : next));
  });
  // Also when the page around it has changed.
  useEffect(() => place());
  useEffect(() => {
    let frame = 0;
    const onMove = () => {
      cancelAnimationFrame(frame);
      // By then, the list has rendered the rows that came into sight.
      frame = requestAnimationFrame(() => place());
    };
    // Scrolling does not bubble.
    document.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, []);

  if (!style) return null;
  const { status, priority, assignee, kind, labels, due, parent } = issue;
  const facts = [
    status.name,
    assignee?.name ?? "Unassigned",
    priority?.name,
    kind?.name,
    due && `Due ${shortDay(due)}`,
    ...labels,
  ];
  return (
    <aside className="preview" aria-label={`Preview of ${issue.key}`} style={style}>
      <p className="muted">
        {parent && `${parent.key} › `}
        {issue.key}
      </p>
      <h2>{issue.summary}</h2>
      <p className="facts">
        <StatusIcon category={status.category} />
        {facts.filter(Boolean).join(" · ")}
      </p>
      {details?.description?.content?.length ? (
        <div className="rich-text">
          <RichText node={details.description} />
        </div>
      ) : (
        isLoading && <p className="muted">Loading</p>
      )}
    </aside>
  );
}
