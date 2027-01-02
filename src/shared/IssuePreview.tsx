import { useEffect, useEffectEvent, useState, type CSSProperties } from "react";
import type { Issue, Person } from "../backend";
import { PersonName } from "./Avatar";
import { RichText } from "./RichText";
import { shortDate, shortDay } from "./dates";
import { FlagIcon } from "./FlagIcon";
import { beside, nextTo } from "./Popover";
import { StatusIcon } from "./StatusIcon";
import { useIssue } from "./useIssue";
import "./IssuePreview.css";

/** The rest of a long description is one key away. */
const SIZE = { width: 400, height: 280 };

/** A comment as far as the inbox knows it. */
export interface Quote {
  commentId: string;
  author: Person | null;
  created: string;
  /** The beginning, without formatting. */
  text: string;
}

interface Props {
  issue: Issue;
  /** What the row is about. It comes before the description. */
  quote?: Quote;
  /** Finds what the card belongs to. Called again whenever that may have moved. */
  findAnchor: () => Element | null;
  /** Leaves what is above and below the anchor in sight. */
  isBeside?: boolean;
  /** Whether it belongs to the mouse and not to the keys. */
  isHovered?: boolean;
}

/** What a row or card has no space for. It never takes the focus. */
export function IssuePreview({ issue, quote, findAnchor, isBeside, isHovered }: Props) {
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
  const comment = details?.comments.find(({ id }) => id === quote?.commentId);
  return (
    <aside
      className="preview"
      aria-label={`Preview of ${issue.key}`}
      data-hovered={isHovered || undefined}
      style={style}
    >
      <p className="muted">
        {parent && `${parent.key} › `}
        {issue.key} {issue.isFlagged && <FlagIcon />}
      </p>
      <h2>{issue.summary}</h2>
      <p className="facts">
        <StatusIcon status={status} />
        {facts.filter(Boolean).join(" · ")}
      </p>
      {quote && (
        <div className="quote">
          <p className="muted">
            <PersonName person={quote.author} none="Someone" /> {shortDate(quote.created)}
          </p>
          <div className="rich-text">
            {comment ? <RichText node={comment.body} /> : <p>{quote.text}</p>}
          </div>
        </div>
      )}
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
