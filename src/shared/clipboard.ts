/**
 * Copies a text that may still be on its way. Browsers only allow it right after a key or click,
 * so waiting for the text first would be too late.
 */
export async function copy(text: string | Promise<string>) {
  const blob = Promise.resolve(text).then((text) => new Blob([text], { type: "text/plain" }));
  // The first one that fails has the better explanation.
  await Promise.all([blob, navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })])]);
}
