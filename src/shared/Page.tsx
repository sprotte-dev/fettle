import type { ReactNode } from "react";
import type { ListState } from "../backend";
import { CreateButton } from "../create/CreateButton";
import { ACTIONS, actionKey, useActions, type ActionId } from "./actions";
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

interface MessageProps {
  title: string;
  text?: string;
  /** What helps to go on from here. */
  action?: ActionId;
  /** More buttons. */
  children?: ReactNode;
}

export function Message({ title, text, action, children }: MessageProps) {
  const actions = useActions();
  return (
    <div className="message" role="status">
      <h2>{title}</h2>
      {text && <p>{text}</p>}
      {action && (
        <button type="button" onClick={() => actions.run(action)}>
          {ACTIONS[action].name} {ACTIONS[action].keys && <kbd>{actionKey(ACTIONS[action])}</kbd>}
        </button>
      )}
      {children}
    </div>
  );
}
