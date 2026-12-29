/** The only kinds of links that work in Fettle. The scheme is in lowercase afterwards. */
export function safeUrl(url: string) {
  const target = URL.parse(url);
  return target && ["http:", "https:", "mailto:"].includes(target.protocol) ? target.href : null;
}

/** Like `safeUrl` for what someone has typed, who can leave out the scheme. */
export const typedUrl = (text: string) =>
  safeUrl(/^[a-z]+:/i.test(text) ? text : `https://${text}`);
