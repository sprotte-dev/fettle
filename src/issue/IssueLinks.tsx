import { openUrl } from "@tauri-apps/plugin-opener";
import { useState, type ReactNode } from "react";
import { ACTIONS, useActions } from "../shared/actions";
import { copy } from "../shared/clipboard";
import { IssueLinksContext, type IssueLinks as Links } from "../shared/issueLinks";
import { MenuItems } from "../shared/Menu";
import type { Anchor } from "../shared/Popover";
import type { IssueLink } from "../shared/urls";

interface Props {
  /** Missing while the login is unknown. */
  site: string | null;
  onOpen: Links["open"];
  children: ReactNode;
}

/** Links to other issues in these texts open in Fettle. */
export function IssueLinks({ site, onOpen, children }: Props) {
  const { shell } = useActions();
  const [menu, setMenu] = useState<{ link: IssueLink; url: string; anchor: Anchor }>();
  const showMenu: Links["showMenu"] = (link, url, anchor) => setMenu({ link, url, anchor });

  return (
    <IssueLinksContext value={site === null ? undefined : { site, open: onOpen, showMenu }}>
      {children}
      {menu && (
        <MenuItems
          name={menu.link.key}
          anchor={menu.anchor}
          items={[
            { name: ACTIONS.open.name, run: () => onOpen(menu.link, false) },
            { name: ACTIONS.openInTab.name, run: () => onOpen(menu.link, true) },
            { name: ACTIONS.openInJira.name, run: () => shell.tell(openUrl(menu.url)) },
            {
              name: ACTIONS.copyLink.name,
              run: () => shell.tell(copy(menu.url), `Copied the link to ${menu.link.key}`),
            },
          ]}
          onClose={() => setMenu(undefined)}
        />
      )}
    </IssueLinksContext>
  );
}
