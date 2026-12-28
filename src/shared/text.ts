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
