import { tip } from "./Tooltip";
import "./FlagIcon.css";

const LABEL = { role: "img", "aria-label": "Flagged", ...tip("Flagged") };

/** Someone has marked the issue as an impediment. As decoration, something else says so. */
export const FlagIcon = ({ isDecoration = false }) => (
  <svg
    className="flag-icon"
    viewBox="0 0 14 14"
    {...(isDecoration ? { "aria-hidden": true } : LABEL)}
  >
    <path d="M3 1.5v11" />
    <path d="M3 2h8.2L9.4 5l1.8 3H3Z" className="cloth" />
  </svg>
);
