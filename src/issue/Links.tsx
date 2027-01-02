import { useState, type ReactNode } from "react";
import { removeLink, type Content, type Link, type LinkedIssue } from "../backend";
import { ACTIONS, useActions } from "../shared/actions";
import { copy } from "../shared/clipboard";
import { CloseIcon } from "../shared/icons";
import { isForTab } from "../shared/keys";
import { MenuItems } from "../shared/Menu";
import { useChoosing } from "../shared/pickers";
import { Popover, type Anchor } from "../shared/Popover";
import { announce, useAccount } from "../shared/saved";
import { StatusIcon } from "../shared/StatusIcon";
import { branchName } from "../shared/text";
import { tip } from "../shared/Tooltip";
import "./Links.css";

interface Props {
  issueId: string;
  content: Content;
  onOpen: (issue: LinkedIssue, inTab: boolean) => void;
  /** Gives the focus back to the page when the row that had it is gone. */
  onRemoved: () => void;
}

export function Links({ issueId, content: { links, subtasks }, onOpen, onRemoved }: Props) {
  const account = useAccount();
  const { shell } = useActions();
  const [menu, setMenu] = useState<{ issue: LinkedIssue; linkId?: string; anchor: Anchor }>();
  const [removing, setRemoving] = useState<{ linkId: string; anchor: Anchor }>();
  // A sync can remove any of them while something about it is open.
  const linkOf = (id: string | undefined) => links.find((link) => link.id === id);
  const removed = linkOf(removing?.linkId);
  const marked = linkOf(menu?.linkId);
  const isMenuCurrent =
    menu && (menu.linkId ? marked : subtasks.some(({ id }) => id === menu.issue.id));

  const row = (issue: LinkedIssue, link?: Link) => (
    <li key={link?.id ?? issue.id}>
      <button
        type="button"
        className="content-row"
        onClick={(event) => onOpen(issue, isForTab(event))}
        onContextMenu={(event) => {
          event.preventDefault();
          const anchor = { x: event.clientX, y: event.clientY };
          setMenu({ issue, linkId: link?.id, anchor });
        }}
      >
        <span className="status" {...tip(issue.status.name)}>
          <StatusIcon status={issue.status} isNamed />
        </span>{" "}
        <span className="muted">{issue.key}</span> <span className="name">{issue.summary}</span>
      </button>
      {link && (
        <button
          type="button"
          className="icon-button quiet"
          aria-label={`Remove link to ${issue.key}`}
          {...tip("Remove link")}
          onClick={(event) => setRemoving({ linkId: link.id, anchor: event.currentTarget })}
        >
          <CloseIcon />
        </button>
      )}
    </li>
  );

  const done = subtasks.filter(({ status }) => status.category === "done").length;
  return (
    <>
      {subtasks.length > 0 && (
        <Section title="Subtasks" note={`${done} of ${subtasks.length} done`}>
          <ul>{subtasks.map((issue) => row(issue))}</ul>
        </Section>
      )}
      {links.length > 0 && (
        <Section title="Linked issues">
          {[...new Set(links.map(({ relation }) => relation))].map((relation) => (
            <div key={relation} role="group" aria-label={relation}>
              <h3>{relation}</h3>
              <ul>{links.map((link) => link.relation === relation && row(link.issue, link))}</ul>
            </div>
          ))}
        </Section>
      )}
      {menu && isMenuCurrent && (
        <MenuItems
          name={menu.issue.key}
          anchor={menu.anchor}
          items={[
            { name: "Open", run: () => onOpen(menu.issue, false) },
            { name: ACTIONS.openInTab.name, run: () => onOpen(menu.issue, true) },
            {
              name: "Copy key",
              run: () => shell.tell(copy(menu.issue.key), `Copied ${menu.issue.key}`),
            },
            {
              name: ACTIONS.copyBranch.name,
              run: () => {
                const name = branchName(menu.issue);
                shell.tell(copy(name), `Copied ${name}`);
              },
            },
            ...(marked
              ? [
                  {
                    name: "Remove link",
                    run: () => setRemoving({ linkId: marked.id, anchor: menu.anchor }),
                  },
                ]
              : []),
          ]}
          onClose={() => setMenu(undefined)}
        />
      )}
      {removing && removed && (
        <RemoveLink
          key={removed.id}
          anchor={removing.anchor}
          issueIds={[issueId, removed.issue.id]}
          onRemove={() => removeLink(account, issueId, removed)}
          onClose={() => setRemoving(undefined)}
          onRemoved={onRemoved}
        >
          {removed.relation} <strong>{removed.issue.key}</strong>
        </RemoveLink>
      )}
    </>
  );
}

/** A titled part of the page. */
export function Section(props: { title: string; note?: string; children: ReactNode }) {
  const { title, note, children } = props;
  return (
    <section className="content-section links" aria-label={title}>
      <h2>
        {title} <span className="muted">{note}</span>
      </h2>
      {children}
    </section>
  );
}

interface RemoveProps {
  /** Says which link it is. */
  children: ReactNode;
  anchor: Anchor;
  /** The issues whose pages show the link. */
  issueIds: string[];
  onRemove: () => Promise<void>;
  onClose: () => void;
  onRemoved: () => void;
}

/** Asks before it removes a link. */
export function RemoveLink(props: RemoveProps) {
  const { children, anchor, issueIds, onRemove, onClose, onRemoved } = props;
  const account = useAccount();
  const { error, isBusy, run } = useChoosing(onClose);

  async function remove(isOpen: () => boolean) {
    await onRemove();
    // The row disappears with this, and it cannot take the focus back.
    const wasOpen = isOpen();
    await announce(account, { issues: issueIds, lists: [], projects: false });
    if (wasOpen) onRemoved();
  }

  return (
    <Popover
      label="Remove link"
      className="confirm"
      anchor={anchor}
      size={{ width: 280, height: 160 }}
      onClose={onClose}
    >
      <p>{children}</p>
      {error !== undefined && <p role="alert">{error}</p>}
      <button type="button" aria-busy={isBusy} onClick={() => run(remove)}>
        {isBusy ? "Removing" : "Remove link"}
      </button>
      <button type="button" onClick={onClose}>
        Cancel
      </button>
    </Popover>
  );
}
