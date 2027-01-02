/** Finds texts that contain every word of the query, like the search in Rust does. */
export function finder(query: string) {
  const words = query.toLowerCase().split(/\s+/);
  return (text: string) => {
    const lowercase = text.toLowerCase();
    return words.every((word) => lowercase.includes(word));
  };
}

/** Like "240 kB", counted in thousands like the Finder does. */
export function fileSize(bytes: number) {
  if (bytes < 1000) return `${bytes} bytes`;
  const units = ["kB", "MB", "GB"];
  let size = bytes / 1000;
  while (size >= 999.5 && units.length > 1) {
    size /= 1000;
    units.shift();
  }
  return `${size < 9.95 && units[0] !== "kB" ? size.toFixed(1) : Math.round(size)} ${units[0]}`;
}

/** Letters that are written out, or that Unicode does not split into a letter and its accent. */
const SPELLINGS: Record<string, string> = {
  ä: "ae",
  ö: "oe",
  ü: "ue",
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
};

/** Like "TEA-12-order-more-tea", or only the key when nothing is left of the summary. */
export function branchName({ key, summary }: { key: string; summary: string }) {
  const words = summary
    .normalize("NFC")
    .toLowerCase()
    .replace(/[äöüßæœøłđ]/g, (letter) => SPELLINGS[letter])
    .normalize("NFD")
    .replace(/[\p{M}'’]/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  // Ends after a whole word, unless the first one is too long already.
  const short = /^.{1,50}(?=-|$)/.exec(words)?.[0] ?? words.slice(0, 50);
  return short ? `${key}-${short}` : key;
}

/** More names would say less. */
const MOST_NAMES = 5;

export const issuesText = (count: number) => (count === 1 ? "1 issue" : `${count} issues`);

/** Like "DEMO-1, DEMO-2 and 8 more". */
export function keysText(keys: string[]) {
  if (keys.length <= MOST_NAMES + 1) return keys.join(", ");
  return `${keys.slice(0, MOST_NAMES).join(", ")} and ${keys.length - MOST_NAMES} more`;
}
