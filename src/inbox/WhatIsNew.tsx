import type { NewsEvent } from "../backend";
import { Avatar } from "../shared/Avatar";
import { fullDate, shortDate } from "../shared/dates";
import { tip } from "../shared/Tooltip";
import { describe } from "./news";
import "./WhatIsNew.css";

interface Props {
  events: NewsEvent[];
  onShowComment: (id: string) => void;
}

/** Says at the top of an issue what the user has missed. */
export function WhatIsNew({ events, onShowComment }: Props) {
  if (events.length === 0) return null;
  return (
    <section className="news" aria-label="New">
      <ul>
        {describe(events).map(({ person, who, text, created, commentId }) => (
          <li key={`${person?.id} ${text}`}>
            <Avatar person={person} />
            <span className="what">
              <strong>{who}</strong>{" "}
              {commentId === undefined ? (
                text
              ) : (
                <button type="button" onClick={() => onShowComment(commentId)}>
                  {text}
                </button>
              )}
            </span>
            <time className="muted" dateTime={created} {...tip(fullDate(created))}>
              {shortDate(created)}
            </time>
          </li>
        ))}
      </ul>
    </section>
  );
}
