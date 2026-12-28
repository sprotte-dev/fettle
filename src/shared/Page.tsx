import type { ReactNode } from "react";
import type { ListState } from "../backend";
import { CreateButton } from "../create/CreateButton";
import { SearchIcon, SidebarIcon, StateIcon } from "./icons";
import { ActionButton } from "./Tooltip";
import "./Page.css";

interface Props {
  title: string;
  /** The list that a saved filter belongs to. */
  subtitle?: string;
  state?: ListState;
  /** Buttons that only this page has. */
  buttons?: ReactNode;
  children: ReactNode;
}

/** A list or a board with its title bar. */
export function Page({ title, subtitle, state, buttons, children }: Props) {
  return (
    <>
      <header className="toolbar" data-tauri-drag-region="deep">
        <ActionButton action="sidebar">
          <SidebarIcon />
        </ActionButton>
        <h1>{title}</h1>
        {subtitle && <span className="subtitle muted">{subtitle}</span>}
        <StateIcon state={state} />
        <span className="space" />
        {buttons}
        <CreateButton />
        <ActionButton action="search">
          <SearchIcon />
        </ActionButton>
      </header>
      {children}
    </>
  );
}

export function Message({ title, text }: { title: string; text?: string }) {
  return (
    <div className="message" role="status">
      <h2>{title}</h2>
      {text && <p>{text}</p>}
    </div>
  );
}
