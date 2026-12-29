//! Jira names its own emojis instead of sending a character. `emojis.ts` does the same for the
//! window. The names are from <https://api-private.atlassian.com/emoji/atlassian>.

use std::{collections::HashMap, sync::LazyLock};

use serde_json::Value;

static CHARACTERS: LazyLock<HashMap<&str, &str>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("emojis.json")).expect("the file has only names and texts")
});

/// What to show for an emoji. Without a suitable character, this is its name.
pub(crate) fn emoji_text(attrs: &Value) -> &str {
    let attribute = |name: &str| attrs[name].as_str().filter(|value| !value.is_empty());
    let id = attribute("id");
    let shown = attribute("text")
        .or(attribute("shortName"))
        .or(id)
        .unwrap_or_default();
    // Emojis that a company has added can have the same names, but other IDs.
    if id.is_some_and(|id| !id.starts_with("atlassian-")) {
        return shown;
    }
    let name = shown.strip_prefix(':').and_then(|s| s.strip_suffix(':'));
    name.and_then(|name| CHARACTERS.get(without_color(name)))
        .unwrap_or(&shown)
}

/// Numbers exist in many colors: `1_one_circle_red`.
fn without_color(name: &str) -> &str {
    ["_circle_", "_square_"]
        .iter()
        .find_map(|shape| name.split_once(shape))
        .map_or(name, |(number, _)| number)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn shows_a_character_only_for_emojis_of_jira() {
        let named = |id: &str, name: &str| {
            let attrs = json!({ "id": id, "shortName": name, "text": name });
            emoji_text(&attrs).to_owned()
        };
        assert_eq!(named("atlassian-check_mark", ":check_mark:"), "✅");
        assert_eq!(
            named("atlassian-1_one_circle_red", ":1_one_circle_red:"),
            "1️⃣"
        );
        assert_eq!(
            named("atlassian-12_twelve_square_teal", ":12_twelve_square_teal:"),
            "⑫"
        );
        assert_eq!(named("atlassian-logo_jira", ":logo_jira:"), ":logo_jira:");
        assert_eq!(named("5f1c-kettle", ":check_mark:"), ":check_mark:");

        let tea = json!({ "id": "1f375", "shortName": ":tea:", "text": "🍵" });
        assert_eq!(emoji_text(&tea), "🍵");
        assert_eq!(
            emoji_text(&json!({ "shortName": ":info:", "text": "" })),
            "ℹ️"
        );
        assert_eq!(emoji_text(&json!({ "shortName": ":kettle:" })), ":kettle:");
        assert_eq!(emoji_text(&json!({})), "");
    }
}
