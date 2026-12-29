import type { Status } from "../backend";
import "./StatusIcon.css";

/** Eight dashes around the circle. WebKit ignores `pathLength` here. */
const DASHES = `2.6 ${(Math.PI * 2 * 5.75) / 8 - 2.6}`;

interface Props {
  status: Pick<Status, "name" | "category">;
  /** For places where the status is not also written next to the icon. */
  isNamed?: boolean;
}

/** A dashed, empty, half-filled or complete circle, so the status does not depend on color. */
export function StatusIcon({ status, isNamed = false }: Props) {
  const shape = shapeOf(status);
  return (
    <svg
      className={`status-icon ${shape}`}
      viewBox="0 0 14 14"
      role="img"
      aria-label={isNamed ? status.name : undefined}
      aria-hidden={!isNamed}
    >
      {shape === "done" ? (
        <>
          <circle cx="7" cy="7" r="6.5" fill="currentColor" />
          <path d="m4.2 7.2 2 2 3.6-4.2" className="check" />
        </>
      ) : (
        <circle
          cx="7"
          cy="7"
          r="5.75"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray={shape === "backlog" ? DASHES : undefined}
        />
      )}
      {shape === "inProgress" && <path d="M7 3.5a3.5 3.5 0 0 1 0 7Z" fill="currentColor" />}
    </svg>
  );
}

/** Jira has no category for a backlog, and some workflows count theirs as in progress. */
const shapeOf = ({ name, category }: Props["status"]) =>
  category !== "done" && /\bbacklog\b/i.test(name) ? "backlog" : category;
