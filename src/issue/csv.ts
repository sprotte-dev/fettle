const SEPARATORS = [",", ";", "\t", "|"];

/**
 * The first rows of a CSV file, at most `most` and without empty ones. Quoted cells can contain
 * separators and line breaks. Without a `separator`, the first line decides.
 */
export function csvRows(text: string, most = Infinity, separator?: string) {
  // Some programs tell Excel the separator like this.
  const hint = /^sep=([^\w\s]|\t)(?:\r?\n|$)/i.exec(text);
  const between = separator ?? hint?.[1] ?? mostFrequentSeparator(text);
  const endOfCell = new RegExp(`[\\r\\n${between === "\t" ? "\\t" : `\\${between}`}]|$`, "g");
  const rows: string[][] = [];
  let row: string[] = [];
  let position = hint?.[0].length ?? 0;
  while (position < text.length && rows.length < most) {
    const quoted = text[position] === '"' ? quotedCell(text, position) : undefined;
    endOfCell.lastIndex = quoted?.end ?? position;
    const end = endOfCell.exec(text)!.index;
    // What follows the quotes belongs to the cell, although it should not be there.
    row.push(quoted ? quoted.content + text.slice(quoted.end, end) : text.slice(position, end));
    position = end + 1;
    if (text[end] === between) {
      if (position < text.length) continue;
      row.push("");
    }
    if (row.some((cell) => cell !== "")) rows.push(row);
    row = [];
  }
  return rows;
}

/** `start` is the first quote. Two quotes in the cell stand for one. */
function quotedCell(text: string, start: number) {
  let end = start;
  do {
    end = text.indexOf('"', end + 1);
    if (end === -1) end = text.length;
    else if (text[end + 1] === '"') end += 1;
    else break;
  } while (end < text.length);
  return {
    content: text.slice(start + 1, end).replaceAll('""', '"'),
    end: Math.min(end + 1, text.length),
  };
}

/** Excel uses the one of the country. */
function mostFrequentSeparator(text: string) {
  const start = text.slice(0, 10_000).replace(/"[^"]*"/g, "");
  const [line] = start.split(/[\r\n]/, 1);
  const count = (separator: string) => line.split(separator).length;
  return SEPARATORS.reduce((best, other) => (count(other) > count(best) ? other : best));
}
