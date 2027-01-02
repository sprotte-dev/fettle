import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { loadWebLinks, removeWebLink, type WebLink } from "../backend";
import { useActions } from "../shared/actions";
import { copy } from "../shared/clipboard";
import { CloseIcon } from "../shared/icons";
import { MenuItems } from "../shared/Menu";
import type { Anchor } from "../shared/Popover";
import { useAccount } from "../shared/saved";
import { tip } from "../shared/Tooltip";
import { SETTLED } from "../shared/useIssue";
import { RemoveLink, Section } from "./Links";

interface Props {
  issueId: string;
  /** When the issue was changed, which can be a new link. Missing while that is being loaded. */
  updated: string | undefined;
  /** `null` when they were never loaded. */
  links: WebLink[] | null;
  /** Gives the focus back to the page when the row that had it is gone. */
  onRemoved: () => void;
}

/** The links to other websites. Nothing is loaded from there, also no icon. */
export function WebLinks({ issueId, updated, links, onRemoved }: Props) {
  const account = useAccount();
  const { shell } = useActions();
  const { error, retry } = useLoading(issueId, updated);
  // Both keep the link as it was shown, so that nobody removes what it has become since.
  const [menu, setMenu] = useState<{ link: WebLink; anchor: Anchor }>();
  const [removing, setRemoving] = useState<{ link: WebLink; anchor: Anchor }>();
  // Loading them again can change or remove it while its menu is open.
  const marked = links?.find(({ id }) => id === menu?.link.id);

  if (!links) {
    if (error === undefined) return null;
    return (
      <Section title="Web links">
        <p className="not-loaded muted">
          They are not loaded yet: {error}{" "}
          <button type="button" onClick={retry}>
            Try again
          </button>
        </p>
      </Section>
    );
  }
  if (links.length === 0) return null;
  return (
    <Section title="Web links">
      <ul>
        {links.map((link) => (
          <li key={link.id}>
            <button
              type="button"
              className="content-row web-link"
              {...tip(link.url)}
              onClick={() => shell.tell(openUrl(link.url))}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({ link, anchor: { x: event.clientX, y: event.clientY } });
              }}
            >
              <span className="name">
                {link.title} <span className="muted">{about(link)}</span>
              </span>{" "}
              <span className="host muted">{link.host}</span>
            </button>
            {canRemove(link) && (
              <button
                type="button"
                className="icon-button quiet"
                aria-label={`Remove link to ${link.title}`}
                {...tip("Remove link")}
                onClick={(event) => setRemoving({ link, anchor: event.currentTarget })}
              >
                <CloseIcon />
              </button>
            )}
          </li>
        ))}
      </ul>
      {menu && marked && (
        <MenuItems
          name={marked.title}
          anchor={menu.anchor}
          items={[
            { name: "Open in browser", run: () => shell.tell(openUrl(marked.url)) },
            {
              name: "Copy address",
              run: () => shell.tell(copy(marked.url), "Copied the address"),
            },
            ...(canRemove(marked)
              ? [
                  {
                    name: "Remove link",
                    run: () => setRemoving({ link: menu.link, anchor: menu.anchor }),
                  },
                ]
              : []),
          ]}
          onClose={() => setMenu(undefined)}
        />
      )}
      {removing && links.some(({ id }) => id === removing.link.id) && (
        <RemoveLink
          key={removing.link.id}
          anchor={removing.anchor}
          issueIds={[issueId]}
          onRemove={() => removeWebLink(account, issueId, removing.link)}
          onClose={() => setRemoving(undefined)}
          onRemoved={onRemoved}
        >
          <strong>{removing.link.title}</strong> {removing.link.host}
        </RemoveLink>
      )}
    </Section>
  );
}

/** What an app has added says something about its page, and not every app adds it again. */
const canRemove = ({ app }: WebLink) => app === null;

/** What apps say about the page. Their title alone is often only "Page". */
const about = ({ summary, relation, app }: WebLink) =>
  [summary, relation, app].filter((text) => text !== null).join(" · ");

/** Loads them when the issue is opened and after every change. What is saved stays until then. */
function useLoading(issueId: string, updated: string | undefined) {
  const account = useAccount();
  const [error, setError] = useState<string>();
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (updated === undefined) return;
    let isCurrent = true;
    const timer = setTimeout(async () => {
      try {
        await loadWebLinks(account, issueId);
        if (isCurrent) setError(undefined);
      } catch (error) {
        if (isCurrent) setError(String(error));
      }
    }, SETTLED);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [account, issueId, updated, tries]);

  return { error, retry: () => setTries((tries) => tries + 1) };
}
