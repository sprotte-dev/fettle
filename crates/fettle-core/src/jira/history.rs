//! Who has changed what, and when.

use std::collections::HashMap;

use jiff::Timestamp;
use reqwest::Method;
use serde::{Deserialize, Deserializer, de::Error};
use serde_json::json;

use super::{JiraClient, JiraError, raw::RawUser, search::IDS_PER_REQUEST};
use crate::issue::{HistoryEntry, HistoryItem, HistoryValue, Person};

/// Jira writes them down for itself: the order on a board, and the numbers of logged work.
const NOISE: [&str; 2] = ["Rank", "WorklogId"];

/// Everything that someone has changed at once.
pub(crate) struct Entry {
    pub id: String,
    pub author: Option<Person>,
    pub created: Timestamp,
    pub items: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Item {
    #[serde(default)]
    pub field: String,
    #[serde(default)]
    pub field_id: Option<String>,
    /// The ID of the value, where it has one.
    pub from: Option<String>,
    pub to: Option<String>,
    /// The value as a person reads it.
    #[serde(rename = "fromString")]
    pub from_name: Option<String>,
    #[serde(rename = "toString")]
    pub to_name: Option<String>,
}

impl JiraClient {
    /// The changes of these fields, at most 10, by issue ID, oldest first. Leaves out everything
    /// else that someone has changed at the same time. Without fields, it is every change.
    pub(crate) async fn history(
        &self,
        issue_ids: &[String],
        fields: &[&str],
    ) -> Result<HashMap<String, Vec<Entry>>, JiraError> {
        let mut found: HashMap<String, Vec<Entry>> = HashMap::new();
        for ids in issue_ids.chunks(IDS_PER_REQUEST) {
            let mut next: Option<String> = None;
            loop {
                let mut body = json!({
                    "issueIdsOrKeys": ids, "maxResults": 1000,
                });
                if !fields.is_empty() {
                    body["fieldIds"] = fields.into();
                }
                if let Some(token) = &next {
                    body["nextPageToken"] = token.as_str().into();
                }
                let request = self
                    .request(Method::POST, "/rest/api/3/changelog/bulkfetch")
                    .json(&body);
                let page: RawPage = self.send(request).await?;
                for issue in page.issue_change_logs {
                    let entries = issue.change_histories.into_iter().map(Entry::from);
                    found.entry(issue.issue_id).or_default().extend(entries);
                }
                if page.next_page_token.is_some() && page.next_page_token == next {
                    return Err(JiraError::IncompleteResults);
                }
                next = page.next_page_token;
                if next.is_none() {
                    break;
                }
            }
        }
        Ok(found)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPage {
    issue_change_logs: Vec<RawHistory>,
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawHistory {
    issue_id: String,
    change_histories: Vec<RawEntry>,
}

#[derive(Deserialize)]
struct RawEntry {
    id: String,
    author: Option<RawUser>,
    #[serde(deserialize_with = "milliseconds")]
    created: Timestamp,
    items: Vec<Item>,
}

impl From<RawEntry> for Entry {
    fn from(raw: RawEntry) -> Self {
        Self {
            id: raw.id,
            author: raw.author.map(Person::from),
            created: raw.created,
            items: raw.items,
        }
    }
}

impl Entry {
    /// `None` when there is nothing in it for a person.
    pub(crate) fn readable(self) -> Option<HistoryEntry> {
        let items: Vec<_> = self
            .items
            .into_iter()
            .filter(|item| !NOISE.contains(&item.field.as_str()))
            .map(|item| HistoryItem {
                field: item.field,
                from: value(item.from, item.from_name),
                to: value(item.to, item.to_name),
            })
            .collect();
        (!items.is_empty()).then_some(HistoryEntry {
            id: self.id,
            author: self.author,
            created: self.created,
            items,
        })
    }
}

fn value(id: Option<String>, text: Option<String>) -> Option<HistoryValue> {
    let id = id.filter(|id| !id.is_empty());
    let has_several = id.as_ref().is_some_and(|id| id.starts_with('['));
    // Archiving an issue has only the raw value. An empty text means that there is none.
    let text = text.or_else(|| id.clone())?;
    let text = if has_several {
        without_brackets(&text)
    } else {
        &text
    };
    (!text.is_empty()).then(|| HistoryValue {
        id,
        text: text.to_owned(),
    })
}

/// Jira writes several values as "[1, 2]".
pub(crate) fn without_brackets(text: &str) -> &str {
    let inner = text
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'));
    inner.unwrap_or(text)
}

/// Everywhere else, Jira writes times as text.
fn milliseconds<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Timestamp, D::Error> {
    Timestamp::from_millisecond(i64::deserialize(deserializer)?).map_err(D::Error::custom)
}
