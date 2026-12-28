/** Finds texts that contain every word of the query, like the search in Rust does. */
export function finder(query: string) {
  const words = query.toLowerCase().split(/\s+/);
  return (text: string) => {
    const lowercase = text.toLowerCase();
    return words.every((word) => lowercase.includes(word));
  };
}
