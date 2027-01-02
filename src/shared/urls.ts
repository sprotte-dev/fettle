import { createContext } from "react";
import type { ProjectChoice } from "../backend";

/** The address of the Jira site that Fettle shows. Missing while the login is unknown. */
export const SiteContext = createContext<string | null>(null);

/** A link to a Jira site that is not the one in Fettle. */
export interface OtherSite {
  /** Its name, such as "my-team.atlassian.net". */
  name: string;
  /** Where the link leads. */
  url: string;
}

/** The name of the Jira site that a link leads to, unless it is `site`. */
function otherSite(url: string, site: string | null) {
  // Without punctuation that follows the address in a text.
  const address = /^https:\/\/[^/?#\s]*[a-z\d]/i.exec(url)?.[0];
  const target = address ? URL.parse(address) : null;
  return target?.hostname.endsWith(".atlassian.net") && target.origin !== site
    ? target.host
    : undefined;
}

export const leadsTo = ({ name }: OtherSite) => `This link leads to another Jira site, ${name}.`;

/** The only kinds of links that work in Fettle. The scheme is in lowercase afterwards. */
export function safeUrl(url: string) {
  const target = URL.parse(url);
  return target && ["http:", "https:", "mailto:"].includes(target.protocol) ? target.href : null;
}

/** Like `safeUrl` for what someone has typed, who can leave out the scheme. */
export const typedUrl = (text: string) => safeUrl(SCHEME.test(text) ? text : `https://${text}`);

/** The colon can also be the one of a port, but only after a name with a dot or `localhost`. */
const SCHEME = /^(?!(?:localhost|[^:]*\.[^:]*):\d+(?:[/?#]|$))[a-z][a-z\d+.-]*:/i;

/** An issue that a text links to. */
export interface IssueLink {
  key: string;
  /** Where its page should start. */
  commentId?: string;
}

/** The ID of the attachment on this site that a link leads to. Jira has several addresses for it. */
export function attachmentLink(url: string, site: string) {
  const target = URL.parse(url);
  if (target?.origin !== site) return;
  const path =
    /^\/(?:jira\/|servicedesk\/customershim\/)?(?:secure\/(?:attachment|thumbnail)|rest\/api\/\w+\/attachment\/(?:content|thumbnail))\/(\d+)(?:\/|$)/;
  return path.exec(target.pathname)?.[1];
}

/** What the link shows if it leads to the page of an issue on this site. */
export function issueLink(url: string, site: string): IssueLink | undefined {
  const target = URL.parse(url);
  if (target?.origin !== site) return;
  const key = /^\/browse\/([a-z]\w+-\d+)\/?$/i.exec(target.pathname)?.[1];
  if (!key) return;
  const commentId = target.searchParams.get("focusedCommentId") ?? undefined;
  return { key: key.toUpperCase(), commentId };
}

/** Not in quotes, where it belongs to the query of the link before. */
const NEXT_LINK = /\s+(?=https?:\/\/(?:[^"]*"[^"]*")*[^"]*$)/i;

/** The links in a text that starts with one. Any other text can be a query that contains links. */
const typedLinks = (text: string) =>
  /^\s*https?:/i.test(text) ? text.split(NEXT_LINK).flatMap((link) => URL.parse(link) ?? []) : [];

/** The first link to another site, unless the text is something else than links. */
export function asOtherSite(text: string, site: string | null): OtherSite | undefined {
  for (const { href: url } of typedLinks(text)) {
    const name = otherSite(url, site);
    if (name) return { name, url };
  }
}

/**
 * The query of a pasted link to a search in Jira, or to a filter on this site. Another site has other
 * issues, and other filters with the same IDs.
 */
export function findQuery(text: string, site: string | null) {
  const [link] = typedLinks(text);
  if (!link || otherSite(link.href, site)) return;
  const jql = link.searchParams.get("jql")?.trim();
  if (jql) return jql;
  const filter = link.searchParams.get("filter");
  return link.origin === site && filter && /^\d+$/.test(filter) ? `filter = ${filter}` : undefined;
}

/** What a text leads to, if anything: an issue of this site or another site. */
interface Target {
  key?: string;
  elsewhere?: OtherSite;
}

/**
 * The issue that the user has typed or pasted, also as a link. A link to another site leads to none
 * here, even if there is one with the same key. A key next to it is probably one of that site. Rust
 * reads it in the same way when it opens the issue, see `find_key`. A word like "utf-8" only counts
 * when there is such a project.
 */
export function findTarget(query: string, projects: ProjectChoice[], site: string | null): Target {
  const keyIn = (text: string) =>
    text
      .split(/[^\w-]+/)
      .find((word) => /^[a-z]\w+-\d+$/i.test(word))
      ?.toUpperCase();
  // Prefer a linked issue, skipping site names that can look like keys.
  let key: string | undefined;
  let elsewhere: OtherSite | undefined;
  for (const token of query.split(/\s+/)) {
    const [plain, ...links] = token.replace(JQL, hideLinks).split("://");
    key ??= keyIn(plain);
    let before = plain;
    for (const [index, link] of links.entries()) {
      const name = /https$/i.test(before) ? otherSite(`https://${link}`, site) : undefined;
      const url = withoutEnd(links.slice(index).join("://"));
      const other = name ? { name, url: `https://${url}` } : undefined;
      // A query can contain keys, but leads to none of them.
      const linked = keyIn(link.replace(/^[^/?#]*/, "").replace(JQL, "$1"));
      if (linked) return other ? { elsewhere: other } : { key: linked };
      elsewhere ??= other;
      // The rest is a part of that link, such as a page to return to.
      if (other) break;
      before = link;
    }
  }
  if (elsewhere) return { elsewhere };
  const isKnown =
    projects.length === 0 || projects.some((project) => key?.startsWith(`${project.key}-`));
  return key && isKnown ? { key } : {};
}

const JQL = /([?&])jql=[^&#]*/g;

/** The links in a query are no links of their own. This means the same in an address. */
const hideLinks = (jql: string) => jql.replaceAll("://", "%3A//");

/** Leaves out what follows a link in a text. A query can end with a bracket that it has opened. */
function withoutEnd(link: string) {
  const count = (text: string, bracket: string) => text.split(bracket).length;
  const trim = (text: string) => text.replace(/[.,;\]]+$/, "");
  let url = trim(link.replace(/[<>"|].*$/, ""));
  while (url.endsWith(")") && count(url, ")") > count(url, "(")) url = trim(url.slice(0, -1));
  return url;
}
