import type { StatusCategory } from "../backend";
import "./StatusIcon.css";

/**
 * An empty, half-filled or complete circle, so the status does not depend on color.
 * Leave out `name` where the status is also written next to the icon.
 */
export function StatusIcon({ category, name }: { category: StatusCategory; name?: string }) {
  return (
    <svg
      className={`status-icon ${category}`}
      viewBox="0 0 14 14"
      role="img"
      aria-label={name}
      aria-hidden={name === undefined}
    >
      {category === "done" ? (
        <>
          <circle cx="7" cy="7" r="6.5" fill="currentColor" />
          <path d="m4.2 7.2 2 2 3.6-4.2" className="check" />
        </>
      ) : (
        <circle cx="7" cy="7" r="5.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
      )}
      {category === "inProgress" && <path d="M7 3.5a3.5 3.5 0 0 1 0 7Z" fill="currentColor" />}
    </svg>
  );
}
