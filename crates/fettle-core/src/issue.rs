use jiff::{Timestamp, civil::Date};
use reqwest::Url;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::{
    change::CommentText,
    fields::{
        FieldTab, FieldValue, FilledField, Form, FormField, ListValues, Options, read_values,
    },
};

/// A Jira issue, reduced to the fields Fettle shows in a list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    /// Jira's internal ID. It stays the same when an issue moves to another project, the key
    /// does not.
    pub id: String,
    pub key: String,
    pub summary: String,
    pub status: Status,
    /// `None` when Jira sends `null` or leaves the field out.
    pub priority: Option<Priority>,
    pub assignee: Option<Person>,
    pub updated: Timestamp,
    /// Assigned to the user.
    pub is_mine: bool,
    /// Part of a running sprint that also contains an issue of the user.
    pub in_sprint: bool,
    /// Someone has marked it as an impediment.
    pub is_flagged: bool,
    /// Whether the option for an impediment is chosen, which the user can change. `None` when Jira
    /// does not allow that, or when Fettle does not know for certain.
    pub impediment: Option<bool>,
    #[serde(flatten)]
    pub fields: Fields,
    /// Whether `fields` and the ID of the priority are known. Issues saved by an older version of
    /// Fettle get them with the next sync. Until then, these fields cannot be edited.
    pub is_complete: bool,
}

impl Issue {
    /// Everyone in the fields.
    pub(crate) fn people(&self) -> impl Iterator<Item = &Person> {
        let others = self.fields.others.values().flatten();
        self.assignee
            .iter()
            .chain(&self.fields.reporter)
            .chain(others.flat_map(FieldValue::people))
    }
}

/// The fields that Fettle has saved since version 5 of the database.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Fields {
    pub kind: Option<Kind>,
    pub labels: Vec<String>,
    pub parent: Option<Parent>,
    pub due: Option<Date>,
    pub reporter: Option<Person>,
    /// Who has written it. The reporter can be someone else.
    pub creator: Option<Person>,
    pub created: Option<Timestamp>,
    pub project: Option<Project>,
    /// Whether customers can see the issue and its comments. `None` when Jira has not said so yet.
    pub has_customers: Option<bool>,
    /// `None` when Jira does not say so, or when nobody can watch issues on this site.
    pub watching: Option<Watching>,
    /// Jira lets the user change nothing in this version of the issue, for example because it is
    /// closed. Only known once Fettle has asked for the issue itself.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_locked: bool,
    /// The fields without a place of their own that the user has chosen for lists.
    #[serde(deserialize_with = "read_values")]
    pub others: ListValues,
}

/// Jira tells everyone who watches an issue about its changes, and the inbox follows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Watching {
    /// Whether the user does.
    pub is_watching: bool,
    /// How many people do, including the user.
    #[serde(alias = "watchCount")]
    pub count: u32,
}

/// The type of an issue, such as bug or story.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kind {
    pub id: String,
    pub name: String,
    pub is_subtask: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Priority {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Parent {
    pub id: String,
    pub key: String,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub key: String,
    pub name: String,
}

/// An issue with everything its own page shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetails {
    #[serde(flatten)]
    pub issue: Issue,
    /// The `updated` time of the version that the description and comments belong to. `None` when
    /// they are not loaded, which is not the same as empty. When it differs from the time of the
    /// issue, they are outdated and must not be edited.
    pub details_from: Option<Timestamp>,
    /// Rich text in the Atlassian Document Format.
    pub description: Option<Value>,
    /// The status changes Jira allows. `None` when they are not loaded.
    pub transitions: Option<Vec<Transition>>,
    /// What Jira has for a finished issue, to compare it with changes. `None` in saved issues.
    #[serde(skip)]
    pub resolution: Option<Resolution>,
    /// The latest comments, oldest first. Jira's search sends at most 20.
    pub comments: Vec<Comment>,
    /// The number of all comments, including those that are not in `comments`.
    pub comment_count: u32,
    /// Only filled when the store shows the issue.
    pub own_comments: OwnComments,
    /// `None` when it is not loaded, which is not the same as empty.
    pub content: Option<Content>,
    /// The first one also has all fields that are in none of them. `None` when they are not loaded.
    pub tabs: Option<Vec<FieldTab>>,
}

impl IssueDetails {
    pub(crate) fn change_comment(
        &mut self,
        CommentText { id, body, .. }: &CommentText,
        now: Timestamp,
    ) {
        match body {
            Some(body) => {
                if let Some(comment) = self.comments.iter_mut().find(|comment| comment.id == *id) {
                    comment.body.clone_from(body);
                    comment.updated = Some(now);
                }
            }
            None => {
                self.comments.retain(|comment| comment.id != *id);
                self.comment_count = self.comment_count.saturating_sub(1);
            }
        }
    }
}

/// What the user can do with their own comments, and what they have already done.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnComments {
    /// The author to look for.
    pub user_id: String,
    #[serde(flatten)]
    pub rights: CommentRights,
    /// What Jira does not have yet. `comments` has it already, but those that are not in there do
    /// not.
    pub edits: Vec<CommentText>,
}

/// What Jira allows the user to do with their own comments.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentRights {
    pub can_edit: bool,
    pub can_delete: bool,
}

/// Which attachments of an issue Jira allows the user to delete.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Deletable {
    All,
    /// Those that the user has added.
    Own,
    None,
}

/// Everything on the page of an issue that is not text.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Content {
    pub attachments: Vec<Attachment>,
    pub links: Vec<Link>,
    /// `None` until someone has opened the issue, because they take a request of their own.
    pub web_links: Option<Vec<WebLink>>,
    pub subtasks: Vec<LinkedIssue>,
    /// All fields that are filled and have no place of their own, see `fields`. `None` when they
    /// are not loaded.
    pub fields: Option<Vec<FilledField>>,
    /// What the user can change of these fields, and whether of the reporter. `None` when it is not
    /// loaded, because Jira only says so about single issues.
    pub form: Option<Form>,
    /// `None` when they are not loaded, because that takes a request of its own.
    pub rights: Option<CommentRights>,
    /// `None` when it is not loaded. It comes with `rights`, but older versions have not saved it.
    pub deletable: Option<Deletable>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    /// As someone has typed it. Never use it as a path, see `files::safe_name`.
    pub name: String,
    pub size: u64,
    pub author: Option<String>,
    /// `None` when Jira does not tell, or when an older version has saved it.
    #[serde(default)]
    pub author_id: Option<String>,
    pub created: Timestamp,
    /// Whether the window can show it.
    pub is_image: bool,
    /// How texts refer to it. `None` until Fettle has found out, see `Login::find_media`.
    #[serde(default)]
    pub media_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Link {
    pub id: String,
    /// What this issue does to the other one, such as "is blocked by".
    pub relation: String,
    pub issue: LinkedIssue,
}

/// Another issue, as far as the page of this one shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkedIssue {
    pub id: String,
    pub key: String,
    pub summary: String,
    pub status: Status,
}

/// A link to a page outside of Jira, such as a document or a design.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebLink {
    pub id: String,
    /// Always `http` or `https`.
    pub url: String,
    /// The website that it really leads to, whatever the texts say.
    pub host: String,
    pub title: String,
    pub summary: Option<String>,
    /// What the page has to do with the issue, such as "mentioned in". Only apps say so.
    pub relation: Option<String>,
    /// The name of the app that has added it, such as "Confluence". `None` for a person.
    pub app: Option<String>,
}

impl WebLink {
    /// `None` when the address is not one of a website.
    pub(crate) fn new(id: String, url: &str, title: String) -> Option<Self> {
        let url = Url::parse(url).ok()?;
        if !matches!(url.scheme(), "http" | "https") {
            return None;
        }
        let host = url.host_str()?;
        Some(Self {
            id,
            host: match url.port() {
                Some(port) => format!("{host}:{port}"),
                None => host.to_owned(),
            },
            url: url.to_string(),
            title,
            summary: None,
            relation: None,
            app: None,
        })
    }
}

/// A way to link two issues.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkType {
    pub id: String,
    /// What the first issue does to the second one, such as "blocks".
    pub outward: String,
    /// The other way round, such as "is blocked by".
    pub inward: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Status {
    pub id: String,
    /// The name in the user's language. Use `category` for decisions.
    pub name: String,
    pub category: StatusCategory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Person {
    pub id: String,
    pub name: String,
    /// Where Jira has the picture, only on the way from Jira to `Store::save_pictures`.
    #[serde(skip)]
    pub picture: Option<String>,
}

/// A way to change the status of an issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub id: String,
    pub to: Status,
    /// Jira requires something that Fettle cannot fill in, which only works in the browser.
    pub needs_input: bool,
    /// Jira requires one of these to be sent along. Empty when it does not ask for a resolution.
    #[serde(default)]
    pub resolutions: Vec<Resolution>,
    /// What else Jira requires. The store leaves out what the issue has already, because Jira keeps
    /// that.
    #[serde(default)]
    pub fields: Vec<FormField>,
    /// What the user can fill in as well, without those that Fettle cannot fill in. The store leaves
    /// out what the issue has already. `None` when an older version has saved the transition.
    #[serde(default)]
    pub optional: Option<Vec<FormField>>,
    /// What the user can choose for all of them. Not part of the transition when it is saved, because all
    /// issues of a type share it.
    #[serde(skip)]
    pub options: Options,
    /// Jira shows a form, but has not said which fields it requires. It only does so for a single
    /// issue.
    #[serde(default)]
    pub has_unknown_form: bool,
}

impl Transition {
    /// An older version has not saved the optional fields, so its forms are loaded again.
    pub(crate) fn has_known_form(&self) -> bool {
        !self.has_unknown_form && self.optional.is_some()
    }

    pub(crate) fn take_form_of(&mut self, known: &Self) {
        *self = Self {
            to: self.to.clone(),
            ..known.clone()
        };
    }
}

/// Why an issue is finished, such as "Fixed" or "Won't do".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Resolution {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: String,
    /// The comment that this one replies to. For a reply to a reply, this is still the first
    /// comment of the thread.
    pub parent_id: Option<String>,
    /// `None` when Jira does not tell, for example for a deleted account. The ID is empty in
    /// comments that an older version has saved.
    #[serde(deserialize_with = "read_author")]
    pub author: Option<Person>,
    pub created: Timestamp,
    /// The last change. `None` when an older version has saved it.
    pub updated: Option<Timestamp>,
    /// Rich text in the Atlassian Document Format.
    pub body: Value,
    /// Jira does not have it yet.
    pub is_waiting: bool,
    /// Hidden from the customers of a service project.
    #[serde(default)]
    pub is_internal: bool,
}

/// Everything that someone has changed at once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HistoryEntry {
    pub id: String,
    /// `None` when Jira does not tell.
    pub author: Option<Person>,
    pub created: Timestamp,
    pub items: Vec<HistoryItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HistoryItem {
    /// The name in Jira's history, which can differ from the one of the field, such as "duedate".
    pub field: String,
    /// `None` when the field had no value.
    pub from: Option<HistoryValue>,
    pub to: Option<HistoryValue>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HistoryValue {
    /// `None` for texts and numbers. A day or a time is only here in a format of its own.
    pub id: Option<String>,
    pub text: String,
}

/// Older versions saved only the name.
fn read_author<'de, D: Deserializer<'de>>(author: D) -> Result<Option<Person>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Author {
        Person(Person),
        Name(String),
    }
    let author = Option::deserialize(author)?;
    Ok(author.map(|author| match author {
        Author::Person(person) => person,
        Author::Name(name) => Person {
            id: String::new(),
            name,
            picture: None,
        },
    }))
}

/// Jira sorts every status, including custom ones, into one of these.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StatusCategory {
    ToDo,
    InProgress,
    Done,
}

impl StatusCategory {
    pub(crate) fn from_jira_key(key: &str) -> Self {
        match key {
            "indeterminate" => Self::InProgress,
            "done" => Self::Done,
            // "new", or "undefined" for a status without a category.
            _ => Self::ToDo,
        }
    }
}

/// Finds issues that contain every word in their key or summary, ignoring case. This runs in Rust
/// because SQLite only ignores case for ASCII letters, so "prüfung" would not find "PRÜFUNG".
pub(crate) struct Search {
    words: Vec<String>,
}

impl Search {
    pub(crate) fn new(query: &str) -> Self {
        let query = query.to_lowercase();
        Self {
            words: query.split_whitespace().map(str::to_owned).collect(),
        }
    }

    pub(crate) fn finds(&self, key: &str, summary: &str) -> bool {
        let text = format!("{key} {summary}").to_lowercase();
        self.words.iter().all(|word| text.contains(word))
    }
}

/// A link leads to this Jira site, which is not the one of the login.
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
#[error("This link leads to another Jira site, {0}.")]
pub struct OtherSite(pub String);

/// Finds the key of an issue in a text, such as a link to its page. A link to another site than
/// `site` leads to no issue here, even if there is one with the same key. A key next to it is
/// probably one of that site.
pub fn find_key(text: &str, site: &str) -> Result<Option<String>, OtherSite> {
    // Prefer a linked issue, skipping site names that can look like keys.
    let mut key = None;
    let mut elsewhere = None;
    for token in text.split_whitespace() {
        let token = without_query(token);
        let mut parts = token.split("://");
        let mut before = parts.next().unwrap();
        key = key.or_else(|| key_in(before));
        for link in parts {
            let end = link.find(['/', '?', '#']).unwrap_or(link.len());
            let (address, path) = link.split_at(end);
            let is_https = before.to_ascii_lowercase().ends_with("https");
            let other = other_site(address, site).filter(|_| is_https);
            match (key_in(path), other) {
                (Some(_), Some(other)) => return Err(OtherSite(other)),
                (Some(linked), None) => return Ok(Some(linked)),
                (None, Some(other)) => {
                    elsewhere.get_or_insert(other);
                    // The rest is a part of that link, such as a page to return to.
                    break;
                }
                (None, None) => {}
            }
            before = link;
        }
    }
    elsewhere.map_or(Ok(key), |other| Err(OtherSite(other)))
}

/// A JQL query in a link can contain keys and other links, but leads to none of them.
fn without_query(token: &str) -> String {
    let parts = token.split(['&', '#']).map(|part| {
        if part.starts_with("jql=") {
            ""
        } else {
            part.split_once("?jql=").map_or(part, |(before, _)| before)
        }
    });
    parts.collect::<Vec<_>>().join("#")
}

/// The name of the Jira site at this address, unless it is `site`.
fn other_site(address: &str, site: &str) -> Option<String> {
    // Without punctuation that follows the address in a text.
    let address = address.trim_end_matches(|letter: char| !letter.is_ascii_alphanumeric());
    let url = Url::parse(&format!("https://{address}")).ok()?;
    let origin = url.origin().ascii_serialization();
    let is_other = url.host_str()?.ends_with(".atlassian.net") && origin != site;
    is_other.then(|| origin.replace("https://", ""))
}

fn key_in(text: &str) -> Option<String> {
    let is_key = |word: &&str| {
        word.split_once('-').is_some_and(|(project, number)| {
            project.starts_with(|first: char| first.is_ascii_alphabetic())
                && project.len() > 1
                && !number.is_empty()
                && number.bytes().all(|digit| digit.is_ascii_digit())
        })
    };
    text.split(|letter: char| !letter.is_ascii_alphanumeric() && !"-_".contains(letter))
        .find(is_key)
        .map(str::to_ascii_uppercase)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn finds_issues_by_every_word_in_key_and_summary() {
        let found = |query: &str| -> Vec<&str> {
            let search = Search::new(query);
            [
                ("DEMO-1", "Kettle does not whistle"),
                ("DEMO-2", "Order more tea"),
                ("SHOP-12", "PRÜFUNG der Rechnung"),
            ]
            .into_iter()
            .filter(|(key, summary)| search.finds(key, summary))
            .map(|(key, _)| key)
            .collect()
        };

        assert_eq!(found("demo-2"), ["DEMO-2"]);
        assert_eq!(found("WHISTLE kettle"), ["DEMO-1"]);
        assert_eq!(found("demo tea"), ["DEMO-2"]);
        assert_eq!(found("prüfung"), ["SHOP-12"]);
        assert!(found("kettle tea").is_empty());
    }

    /// The window reads the same examples in `src/shared/urls.test.ts`.
    #[test]
    fn finds_the_issue_or_the_other_site_that_a_text_leads_to() {
        #[derive(Deserialize)]
        struct Example {
            text: String,
            key: Option<String>,
            elsewhere: Option<String>,
        }
        let examples = include_str!("../tests/fixtures/links.json");
        for example in serde_json::from_str::<Vec<Example>>(examples).unwrap() {
            let expected = match example.elsewhere {
                Some(site) => Err(OtherSite(site)),
                None => Ok(example.key),
            };
            let found = find_key(&example.text, "https://tea.atlassian.net");
            assert_eq!(found, expected, "{}", example.text);
        }
    }

    #[test]
    fn reads_comments_that_an_older_version_has_saved() {
        let read = |author: Value| {
            let comment = json!({
                "id": "1", "author": author, "created": "2026-12-01T10:00:00Z",
                "body": null, "isWaiting": false,
            });
            serde_json::from_value::<Comment>(comment).unwrap().author
        };
        let sam = |id: &str| Person {
            id: id.into(),
            name: "Sam Potter".into(),
            picture: None,
        };

        assert_eq!(read(json!("Sam Potter")), Some(sam("")));
        let saved = serde_json::to_value(sam("sam")).unwrap();
        assert_eq!(read(saved), Some(sam("sam")));
        assert_eq!(read(json!(null)), None);
    }
}
