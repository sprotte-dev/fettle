import { openUrl } from "@tauri-apps/plugin-opener";
import { createContext, use } from "react";
import type { Anchor } from "./Popover";
import { issueLink, type IssueLink } from "./urls";

/** What the page of an issue does with the links to other issues in its texts. */
export interface IssueLinks {
  site: string;
  open: (link: IssueLink, inTab: boolean) => void;
  showMenu: (link: IssueLink, url: string, anchor: Anchor) => void;
}

/** Without it, these links open in the browser like all others. */
export const IssueLinksContext = createContext<IssueLinks | undefined>(undefined);

export function useLinks() {
  const links = use(IssueLinksContext);
  const find = (url: string) => links && issueLink(url, links.site);
  return {
    open(url: string, inTab: boolean) {
      const link = find(url);
      if (link) links!.open(link, inTab);
      else void openUrl(url);
    },
    /** Missing when the system has a menu for the link. */
    menuFor(url: string) {
      const link = find(url);
      return link && ((anchor: Anchor) => links!.showMenu(link, url, anchor));
    },
  };
}
