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

/**
 * The query of a pasted link to a search in Jira, or to a filter on this site. Another site has other
 * filters with the same IDs.
 */
export function findQuery(text: string, site: string | null) {
  const link = /^\s*https?:/i.test(text) ? URL.parse(text) : null;
  if (!link) return;
  const jql = link.searchParams.get("jql")?.trim();
  if (jql) return jql;
  const filter = link.searchParams.get("filter");
  return link.origin === site && filter && /^\d+$/.test(filter) ? `filter = ${filter}` : undefined;
}
