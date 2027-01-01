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

export const ArrangeIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M5 3v10m-2.3-2.3L5 13l2.3-2.3M11 13V3M8.7 5.3 11 3l2.3 2.3" />
  </svg>
);

export const ColumnsIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <rect x="2.2" y="3" width="11.6" height="10" rx="1.5" />
    <path d="M6.1 3v10M9.9 3v10" />
  </svg>
);

export const WatchIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4Z" />
    <circle cx="8" cy="8" r="1.8" />
  </svg>
);

export const EmptyFlagIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M4 2.5v11" />
    <path d="M4 3h8.5l-1.8 3 1.8 3H4Z" />
  </svg>
);

export const HideIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4ZM3 13 13 3" />
  </svg>
);

export const BackIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M10 4 6 8l4 4" />
  </svg>
);

export const ChevronIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="m6 4 4 4-4 4" />
  </svg>
);

/** A box. The styles decide whether its tick is visible. */
export const TickIcon = () => (
  <svg viewBox="0 0 12 12" aria-hidden>
    <rect x="0.5" y="0.5" width="11" height="11" rx="2.5" />
    <path d="m3.2 6.2 2 2 3.6-4.2" />
  </svg>
);

export const PlusIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M8 3.5v9M3.5 8h9" />
  </svg>
);

export const MoreIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path strokeWidth="2" d="M3.5 8h.01M8 8h.01M12.5 8h.01" />
  </svg>
);

export const DashboardIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <rect x="2.5" y="2.5" width="4.6" height="6.4" rx="1" />
    <rect x="8.9" y="2.5" width="4.6" height="3.4" rx="1" />
    <rect x="2.5" y="10.7" width="4.6" height="2.8" rx="1" />
    <rect x="8.9" y="7.7" width="4.6" height="5.8" rx="1" />
  </svg>
);

export const ReadIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="m1.8 8.6 2.9 2.9 6-6.6M8.2 11.2l.3.3 6-6.6" />
  </svg>
);

export const SubtaskIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M3.5 3v6a2 2 0 0 0 2 2h1.7M12 8.5v5M9.5 11h5M6.5 4.5h6" />
  </svg>
);

export const SettingsIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M2.5 5h5.6m3.4 0h2M2.5 11h2m3.4 0h5.6" />
    <circle cx="9.8" cy="5" r="1.7" />
    <circle cx="6.2" cy="11" r="1.7" />
  </svg>
);

export const UpdateIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M8 2.8v7m-3-3 3 3 3-3M3 13.2h10" />
  </svg>
);

export const CloseIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="m4.2 4.2 7.6 7.6m0-7.6-7.6 7.6" />
  </svg>
);

export const ExpandIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M9.5 3H13v3.5M13 3 9.2 6.8M6.5 13H3V9.5M3 13l3.8-3.8" />
  </svg>
);

export const ShrinkIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M13 6.8H9.2V3M9.2 6.8 13 3M3 9.2h3.8V13M6.8 9.2 3 13" />
  </svg>
);

export const LinkIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M7 9a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.9.9" />
    <path d="M9 7a2.6 2.6 0 0 0-3.7 0L3.1 9.2a2.6 2.6 0 0 0 3.7 3.7l.9-.9" />
  </svg>
);

export const BranchIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M4.5 5.2v5.6M11.5 6.7v.3a2 2 0 0 1-2 2h-3a2 2 0 0 0-2 1.8" />
    <circle cx="4.5" cy="3.7" r="1.5" />
    <circle cx="4.5" cy="12.3" r="1.5" />
    <circle cx="11.5" cy="5.2" r="1.5" />
  </svg>
);

export const ExternalIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M9.5 3h3.5v3.5M13 3 7.5 8.5M11.5 9.5V12A1.5 1.5 0 0 1 10 13.5H4A1.5 1.5 0 0 1 2.5 12V6A1.5 1.5 0 0 1 4 4.5h2.5" />
  </svg>
);

export const EditIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="m3 13 .7-2.8 7-7a1.5 1.5 0 0 1 2.1 2.1l-7 7Z" />
  </svg>
);

export const FileIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M4 2.5h5l3 3v8H4ZM9 2.5v3h3" />
  </svg>
);

export const DownloadIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d="M8 2.5v7.5m-3-3 3 3 3-3M3 13h10" />
  </svg>
);

export const LoadingIcon = () => (
  <svg className="state-icon loading" viewBox="0 0 14 14" role="img" aria-label="Loading">
    <path d="M7 2a5 5 0 1 1-5 5" />
  </svg>
);

/** Shows that a list is loading or why it could not be loaded. Otherwise nothing. */
export function StateIcon({ state }: { state: ListState | undefined }) {
  if (state?.error) {
    return (
      <svg
        className="state-icon"
        viewBox="0 0 14 14"
        role="img"
        aria-label={state.error}
        {...tip(state.error)}
      >
        <path d="M7 1.8 12.8 12H1.2Z" />
        <path d="M7 5.6v2.9m0 1.6v.1" />
      </svg>
    );
  }
  return state?.isLoading ? <LoadingIcon /> : null;
}

export const KeyIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <circle cx="5.2" cy="10.8" r="2.7" />
    <path d="m7.2 8.8 6-6M10.6 5.4l2 2" />
  </svg>
);
