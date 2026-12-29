// Jira names its own emojis instead of sending a character. `emojis.rs` does the same for the inbox.
import characters from "../../crates/fettle-core/src/emojis.json";

const CHARACTERS = new Map(Object.entries(characters));

/** What to show for an emoji. Without a suitable character, this is its name. */
export function emojiText({ id, text, shortName }: Record<string, unknown>): string {
  const isName = (value: unknown) => typeof value === "string" && value !== "";
  const shown = String([text, shortName, id].find(isName) ?? "");
  // Emojis that a company has added can have the same names, but other IDs.
  if (isName(id) && !String(id).startsWith("atlassian-")) return shown;
  // Numbers exist in many colors: ":1_one_circle_red:".
  const name = /^:(.+?)(_(circle|square)_[a-z]+)?:$/.exec(shown)?.[1];
  return CHARACTERS.get(name ?? "") ?? shown;
}
