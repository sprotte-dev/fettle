const SEPARATORS = [",", ";", "\t", "|"];
/** Enough of a file to find its separator. */
const LETTERS = 100_000;

/**
 * The first rows of a CSV file, at most `most` and without empty ones. Quoted cells can contain
 * separators and line breaks. Without a `separator`, the first rows decide.
 */
export function csvRows(text: string, most = Infinity, separator?: string) {
  // Some programs tell Excel the separator like this.
  const hint = /^sep=([^\w\s]|\t)(?:\r?\n|$)/i.exec(text);
  const between = separator ?? hint?.[1] ?? likelySeparator(text);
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

/** Excel uses the one of the country. With the right one, the rows have equally many cells. */
function likelySeparator(text: string) {
  // What is in quotes says nothing about it.
  const start = text.slice(0, LETTERS).replace(/"[^"]*"/g, "x");
  const [best] = SEPARATORS.map((separator) => {
    const widths = csvRows(start, 5, separator).map((row) => row.length);
    const least = Math.min(...widths);
    return {
      separator,
      least,
      first: widths[0],
      isEven: least > 1 && least === Math.max(...widths),
    };
  }).sort((a, b) => Number(b.isEven) - Number(a.isEven) || b.least - a.least || b.first - a.first);
  return best.separator;
}
