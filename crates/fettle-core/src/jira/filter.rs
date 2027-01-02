//! Filters that are saved in Jira.

use serde::Deserialize;

use super::{JiraClient, JiraError};

/// More results than anyone reads.
const MOST_FOUND: &str = "50";

#[derive(Debug, Deserialize)]
pub struct Filter {
    pub id: String,
    pub name: String,
    /// Only sent for single filters and favourites.
    #[serde(default)]
    pub(crate) jql: String,
}

impl JiraClient {
    /// The filters that the user has marked with a star, as far as they can still see them.
    pub(crate) async fn favourite_filters(&self) -> Result<Vec<Filter>, JiraError> {
        self.send(self.get("/rest/api/3/filter/favourite")).await
    }

    /// The first filters with this text in their name.
    pub(crate) async fn find_filters(&self, name: &str) -> Result<Vec<Filter>, JiraError> {
        let request = self.get("/rest/api/3/filter/search").query(&[
            ("filterName", name),
            ("isSubstringMatch", "true"),
            ("orderBy", "name"),
            ("maxResults", MOST_FOUND),
        ]);
        let page: FilterPage = self.send(request).await?;
        Ok(page.values)
    }

    pub(crate) async fn filter(&self, id: &str) -> Result<Filter, JiraError> {
        let filter = self
            .send(self.get(&format!("/rest/api/3/filter/{id}")))
            .await;
        filter.map_err(|error: JiraError| match error {
            // Jira does not say more, and sometimes nothing at all.
            JiraError::SiteNotFound(_) => JiraError::FilterGone,
            error if error.is_refusal() => JiraError::FilterGone,
            error => error,
        })
    }
}

impl Filter {
    /// What the filter sorts by. A search for the issues of a filter has to say it again.
    pub(crate) fn order(&self) -> Option<&str> {
        split_order(&self.jql).1
    }
}

/// The conditions of a query, and what it sorts by.
pub(crate) fn split_order(jql: &str) -> (&str, Option<&str>) {
    let mut quote = None;
    let mut is_escaped = false;
    let mut previous = ' ';
    for (index, letter) in jql.char_indices() {
        let starts_word = !previous.is_alphanumeric();
        previous = letter;
        if is_escaped {
            is_escaped = false;
        } else if letter == '\\' {
            is_escaped = true;
        } else if quote.is_some() {
            quote = quote.filter(|quote| *quote != letter);
        } else if matches!(letter, '"' | '\'') {
            quote = Some(letter);
        } else if starts_word
            && let Some(order) =
                after_word(&jql[index..], "order").and_then(|rest| after_word(rest, "by"))
        {
            return (jql[..index].trim(), Some(order));
        }
    }
    (jql.trim(), None)
}

/// What follows the word if the text starts with it.
fn after_word<'a>(text: &'a str, word: &str) -> Option<&'a str> {
    let (start, rest) = text.split_at_checked(word.len())?;
    let is_word = start.eq_ignore_ascii_case(word) && rest.starts_with(char::is_whitespace);
    is_word.then(|| rest.trim())
}

#[derive(Deserialize)]
struct FilterPage {
    values: Vec<Filter>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_what_a_filter_sorts_by() {
        for (jql, order) in [
            ("project = TEA", None),
            ("project = TEA ORDER BY Rank ASC", Some("Rank ASC")),
            (
                "project = TEA order\n by due, key DESC ",
                Some("due, key DESC"),
            ),
            ("ORDER BY created", Some("created")),
            (r#"text ~ "order by \" order by" ORDER BY key"#, Some("key")),
            ("summary ~ 'order by me'", None),
            ("labels = reorder by due", None),
            ("", None),
        ] {
            let filter = Filter {
                id: "1".into(),
                name: "Tea".into(),
                jql: jql.into(),
            };
            assert_eq!(filter.order(), order, "{jql}");
        }
        assert_eq!(
            split_order("project = TEA\nORDER BY key"),
            ("project = TEA", Some("key"))
        );
        assert_eq!(split_order(" project = TEA "), ("project = TEA", None));
    }
}
