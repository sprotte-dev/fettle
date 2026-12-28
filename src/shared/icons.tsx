import type { ListState } from "../backend";
import { tip } from "./Tooltip";
import "./icons.css";

export const SidebarIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <rect x="1.7" y="2.7" width="12.6" height="10.6" rx="2" />
    <path d="M6 3v10" />
  </svg>
);

export const SearchIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <circle cx="7" cy="7" r="4.3" />
    <path d="m10.2 10.2 3.3 3.3" />
  </svg>
);

export const FilterIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M2.5 4.5h11M4.7 8h6.6M6.7 11.5h2.6" />
  </svg>
);

export const CloseIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="m4.2 4.2 7.6 7.6m0-7.6-7.6 7.6" />
  </svg>
);

/** Shows that a list is loading or why it could not be loaded. Otherwise nothing. */
export function StateIcon({ state }: { state: ListState | undefined }) {
  if (state?.error) {
    return (
      <svg className="state-icon" viewBox="0 0 14 14" role="img" aria-label={state.error} {...tip(state.error)}>
        <path d="M7 1.8 12.8 12H1.2Z" />
        <path d="M7 5.6v2.9m0 1.6v.1" />
      </svg>
    );
  }
  if (state?.isLoading) {
    return (
      <svg className="state-icon loading" viewBox="0 0 14 14" role="img" aria-label="Loading">
        <path d="M7 2a5 5 0 1 1-5 5" />
      </svg>
    );
  }
  return null;
}
