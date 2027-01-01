import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { loadWebLinks, type WebLink } from "../backend";
import { useActions } from "../shared/actions";
import { copy } from "../shared/clipboard";
import { MenuItems } from "../shared/Menu";
import type { Anchor } from "../shared/Popover";
import { tip } from "../shared/Tooltip";
import { SETTLED } from "../shared/useIssue";
import { Section } from "./Links";

interface Props {
  issueId: string;
  /** When the issue was changed, which can be a new link. Missing while that is being loaded. */
  updated: string | undefined;
  /** `null` when they were never loaded. */
  links: WebLink[] | null;
}

/** The links to other websites. Nothing is loaded from there, also no icon. */
export function WebLinks({ issueId, updated, links }: Props) {
  const { shell } = useActions();
  const { error, retry } = useLoading(issueId, updated);
  const [menu, setMenu] = useState<{ id: string; anchor: Anchor }>();
  // Loading them again can change or remove it while its menu is open.
  const marked = links?.find((link) => link.id === menu?.id);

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
                setMenu({ id: link.id, anchor: { x: event.clientX, y: event.clientY } });
              }}
            >
              <span className="name">
                {link.title} <span className="muted">{about(link)}</span>
              </span>{" "}
              <span className="host muted">{link.host}</span>
            </button>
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
          ]}
          onClose={() => setMenu(undefined)}
        />
      )}
    </Section>
  );
}

/** What apps say about the page. Their title alone is often only "Page". */
const about = ({ summary, relation, app }: WebLink) =>
  [summary, relation, app].filter((text) => text !== null).join(" · ");

/** Loads them when the issue is opened and after every change. What is saved stays until then. */
function useLoading(issueId: string, updated: string | undefined) {
  const [error, setError] = useState<string>();
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (updated === undefined) return;
    let isCurrent = true;
    const timer = setTimeout(async () => {
      try {
        await loadWebLinks(issueId);
        if (isCurrent) setError(undefined);
      } catch (error) {
        if (isCurrent) setError(String(error));
      }
    }, SETTLED);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [issueId, updated, tries]);

  return { error, retry: () => setTries((tries) => tries + 1) };
}
