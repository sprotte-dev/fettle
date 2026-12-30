import { tip } from "./Tooltip";
import "./FlagIcon.css";

/** Someone has marked the issue as an impediment in Jira. */
export const FlagIcon = () => (
  <svg
    className="flag-icon"
    viewBox="0 0 14 14"
    role="img"
    aria-label="Flagged"
    {...tip("Flagged")}
  >
    <path d="M3 1.5v11" />
    <path d="M3 2h8.2L9.4 5l1.8 3H3Z" className="cloth" />
  </svg>
);
