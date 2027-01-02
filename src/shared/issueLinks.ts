import { openUrl } from "@tauri-apps/plugin-opener";
import { createContext, use } from "react";
import { FilesContext } from "./Media";
import type { Anchor } from "./Popover";
import { attachmentLink, issueLink, type IssueLink } from "./urls";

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
  const files = use(FilesContext);
  /** Files of other issues are missing, so their links open in the browser. */
  function findFile(url: string) {
    const id = links && attachmentLink(url, links.site);
    return id && files?.attachments?.find((attachment) => attachment.id === id);
  }
  const find = (url: string) => links && issueLink(url, links.site);
  return {
    open(url: string, inTab: boolean) {
      const link = find(url);
      const file = findFile(url);
      if (link) links!.open(link, inTab);
      else if (file) files!.showFile(file);
      else void openUrl(url);
    },
    /** Missing when the system has a menu for the link. */
    menuFor(url: string) {
      const link = find(url);
      return link && ((anchor: Anchor) => links!.showMenu(link, url, anchor));
    },
  };
}
