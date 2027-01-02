//! Mirrors the nested JSON that Jira uses for issues.

use std::{collections::HashMap, mem};

use jiff::{Timestamp, civil::Date};
use serde::Deserialize;
use serde_json::{Map, Value};

use super::fields::{EditMeta, FieldMeta, FieldNames, sort_form};
use crate::{
    fields::{FilledField, ListValues, Options, needs_browser},
    files::is_image,
    issue::{
        Attachment, Comment, Content, Fields, Issue, IssueDetails, Kind, Link, LinkType,
        LinkedIssue, OwnComments, Parent, Person, Priority, Project, Resolution, Status,
        StatusCategory, Transition, Watching,
    },
};

#[derive(Deserialize)]
pub(super) struct RawIssue {
    id: String,
    key: String,
    fields: RawFields,
    /// Missing when they were not asked for.
    transitions: Option<Vec<RawTransition>>,
    /// Likewise.
    editmeta: Option<EditMeta>,
}

#[derive(Deserialize)]
struct RawFields {
    summary: String,
    status: RawStatus,
    priority: Option<Priority>,
    assignee: Option<RawUser>,
    updated: Timestamp,
    issuetype: Option<RawKind>,
    #[serde(default)]
    labels: Vec<String>,
    parent: Option<RawParent>,
    duedate: Option<Date>,
    reporter: Option<RawUser>,
    creator: Option<RawUser>,
    created: Option<Timestamp>,
    project: Option<RawProject>,
    watches: Option<Watching>,
    description: Option<Value>,
    comment: Option<RawComments>,
    #[serde(default)]
    attachment: Vec<RawAttachment>,
    #[serde(default)]
    issuelinks: Vec<RawLink>,
    #[serde(default)]
    subtasks: Vec<RawLinkedIssue>,
    #[serde(flatten)]
    others: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawAttachment {
    id: String,
    filename: String,
    #[serde(default)]
    size: u64,
    author: Option<RawUser>,
    created: Timestamp,
    #[serde(default)]
    mime_type: String,
}

/// Only names the issue on the other end, on the side where it is.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawLink {
    id: String,
    r#type: LinkType,
    inward_issue: Option<RawLinkedIssue>,
    outward_issue: Option<RawLinkedIssue>,
}

#[derive(Deserialize)]
struct RawLinkedIssue {
    id: String,
    key: String,
    fields: RawLinkedFields,
}

#[derive(Deserialize)]
struct RawLinkedFields {
    summary: String,
    status: RawStatus,
}

#[derive(Deserialize)]
pub(super) struct RawKind {
    id: String,
    name: String,
    #[serde(default)]
    subtask: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RawProject {
    #[serde(flatten)]
    project: Project,
    project_type_key: Option<String>,
}

#[derive(Deserialize)]
struct RawParent {
    id: String,
    key: String,
    fields: RawParentFields,
}

#[derive(Deserialize)]
struct RawParentFields {
    summary: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTransition {
    id: String,
    to: RawStatus,
    #[serde(default)]
    has_screen: bool,
    fields: Option<HashMap<String, RawFormField>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawFormField {
    #[serde(default)]
    has_default_value: bool,
    #[serde(flatten)]
    meta: FieldMeta,
}

/// One page of comments.
#[derive(Deserialize)]
pub(super) struct RawComments<T = RawComment> {
    pub(super) comments: Vec<T>,
    pub(super) total: u32,
}

/// Comments that were asked for by their IDs.
#[derive(Deserialize)]
pub(super) struct RawCommentList {
    pub(super) values: Vec<RawComment>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RawComment {
    id: String,
    /// Only in replies, and never in comments that come with their issue. Jira sends this one as
    /// a number and does not document it.
    parent_id: Option<Value>,
    author: Option<RawUser>,
    created: Timestamp,
    updated: Option<Timestamp>,
    body: Value,
    /// Also `true` outside of service projects.
    jsd_public: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RawStatus {
    id: String,
    name: String,
    status_category: RawStatusCategory,
}

#[derive(Deserialize)]
struct RawStatusCategory {
    key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RawUser {
    /// Missing for some authors of comments.
    #[serde(default)]
    account_id: String,
    display_name: String,
    #[serde(default)]
    avatar_urls: RawPictures,
    #[serde(default)]
    pub(super) active: bool,
    #[serde(default)]
    pub(super) account_type: String,
}

/// Jira has every picture in several sizes. This one is sharp enough for all places.
#[derive(Default, Deserialize)]
struct RawPictures {
    #[serde(rename = "48x48")]
    largest: Option<String>,
}

impl From<RawUser> for Person {
    fn from(raw: RawUser) -> Self {
        Self {
            id: raw.account_id,
            name: raw.display_name,
            picture: raw.avatar_urls.largest,
        }
    }
}

impl From<RawKind> for Kind {
    fn from(raw: RawKind) -> Self {
        Self {
            id: raw.id,
            name: raw.name,
            is_subtask: raw.subtask,
        }
    }
}

impl From<RawStatus> for Status {
    fn from(raw: RawStatus) -> Self {
        Self {
            id: raw.id,
            name: raw.name,
            category: StatusCategory::from_jira_key(&raw.status_category.key),
        }
    }
}

/// Whether customers can see the issues of a project of this type. A type that Fettle does not know
/// counts as one of these, because an internal comment must never become public.
pub(super) fn has_customers(project_type: &str) -> bool {
    !matches!(project_type, "software" | "business" | "product_discovery")
}

impl RawProject {
    pub(super) fn has_customers(&self) -> Option<bool> {
        let kind = self.project_type_key.as_ref()?;
        Some(has_customers(kind))
    }
}

impl From<RawComment> for Comment {
    fn from(raw: RawComment) -> Self {
        Self {
            id: raw.id,
            parent_id: match raw.parent_id {
                Some(Value::Number(id)) => Some(id.to_string()),
                Some(Value::String(id)) => Some(id),
                _ => None,
            },
            author: raw.author.map(Person::from),
            created: raw.created,
            updated: raw.updated,
            body: raw.body,
            is_waiting: false,
            is_internal: raw.jsd_public == Some(false),
        }
    }
}

impl From<RawAttachment> for Attachment {
    fn from(raw: RawAttachment) -> Self {
        let (author, author_id) = raw
            .author
            .map(|by| (by.display_name, by.account_id))
            .unzip();
        Self {
            is_image: is_image(&raw.mime_type, &raw.filename),
            id: raw.id,
            name: raw.filename,
            size: raw.size,
            author,
            author_id: author_id.filter(|id| !id.is_empty()),
            created: raw.created,
            media_id: None,
        }
    }
}

impl From<RawLinkedIssue> for LinkedIssue {
    fn from(raw: RawLinkedIssue) -> Self {
        Self {
            id: raw.id,
            key: raw.key,
            summary: raw.fields.summary,
            status: raw.fields.status.into(),
        }
    }
}

impl RawLink {
    fn read(self) -> Option<Link> {
        let (relation, issue) = match (self.inward_issue, self.outward_issue) {
            (Some(issue), _) => (self.r#type.inward, issue),
            (None, issue) => (self.r#type.outward, issue?),
        };
        Some(Link {
            id: self.id,
            relation,
            issue: issue.into(),
        })
    }
}

impl From<RawTransition> for Transition {
    fn from(raw: RawTransition) -> Self {
        let has_unknown_form = raw.has_screen && raw.fields.is_none();
        let mut asked = raw.fields.unwrap_or_default();
        asked.retain(|id, _| !ALWAYS_THERE.contains(&&**id));
        let (mut required, optional): (HashMap<_, _>, HashMap<_, _>) = asked
            .into_iter()
            .partition(|(_, field)| field.meta.required && !field.has_default_value);
        let resolutions: Vec<_> = required
            .get("resolution")
            .into_iter()
            .flat_map(|field| &field.meta.allowed_values)
            .filter_map(|value| Resolution::deserialize(value).ok())
            .collect();
        // Without a choice, it stays a field that Fettle cannot fill in.
        if !resolutions.is_empty() {
            required.remove("resolution");
        }
        let mut options = Options::new();
        let mut fields: Vec<_> = required
            .into_iter()
            .map(|(id, field)| field.meta.read_required(id, &mut options))
            .collect();
        sort_form(&mut fields);
        let mut optional: Vec<_> = optional
            .into_iter()
            .filter_map(|(id, field)| field.meta.read_optional(id, &mut options))
            .collect();
        sort_form(&mut optional);
        Self {
            id: raw.id,
            to: raw.to.into(),
            needs_input: needs_browser(&fields),
            resolutions,
            fields,
            optional: Some(optional),
            options,
            has_unknown_form,
        }
    }
}

/// No issue is without these.
const ALWAYS_THERE: [&str; 3] = ["summary", "issuetype", "project"];

/// Different ways can lead to the same status. The one that asks for the least is the best.
fn transitions(raw: Vec<RawTransition>) -> Vec<Transition> {
    let effort = |transition: &Transition| {
        (
            transition.needs_input,
            transition.has_unknown_form,
            transition.fields.len() + usize::from(!transition.resolutions.is_empty()),
        )
    };
    let mut transitions: Vec<Transition> = Vec::new();
    for raw in raw {
        let new = Transition::from(raw);
        match transitions
            .iter_mut()
            .find(|known| known.to.id == new.to.id)
        {
            Some(known) if effort(&new) < effort(known) => *known = new,
            Some(_) => {}
            None => transitions.push(new),
        }
    }
    transitions
}

impl RawIssue {
    /// For an answer that was asked for everything. What is missing in it is empty.
    pub(super) fn with_details(mut self, names: &FieldNames) -> IssueDetails {
        let fields = &mut self.fields;
        // It stays with the others, because the page of the issue shows it there.
        let resolution = fields.others.get("resolution");
        let resolution = resolution.and_then(|value| Resolution::deserialize(value).ok());
        let links = mem::take(&mut fields.issuelinks).into_iter();
        let content = Content {
            attachments: convert(mem::take(&mut fields.attachment)),
            links: links.filter_map(RawLink::read).collect(),
            web_links: None,
            subtasks: convert(mem::take(&mut fields.subtasks)),
            fields: Some(names.read(mem::take(&mut fields.others))),
            form: self.editmeta.take().map(EditMeta::read),
            rights: None,
            deletable: None,
        };
        let mut details = IssueDetails::from(self);
        details.content = Some(content);
        details.resolution = resolution;
        details.details_from = Some(details.issue.updated);
        details.transitions.get_or_insert_default();
        details
    }
}

impl RawIssue {
    /// For an answer that was asked for these fields. What is missing in it is empty.
    pub(super) fn for_list(mut self, names: &FieldNames, asked: &[String]) -> IssueDetails {
        let filled = names.read(mem::take(&mut self.fields.others));
        let mut values: ListValues = asked.iter().map(|id| (id.clone(), None)).collect();
        for FilledField { field, value } in filled {
            values.insert(field.id, Some(value));
        }
        let mut details = IssueDetails::from(self);
        details.issue.fields.others = values;
        details
    }
}

fn convert<A, B: From<A>>(raw: Vec<A>) -> Vec<B> {
    raw.into_iter().map(B::from).collect()
}

/// `is_mine`, `in_sprint`, `is_flagged` and `impediment` depend on more than the issue itself, so
/// the store fills them in.
impl From<RawIssue> for IssueDetails {
    fn from(raw: RawIssue) -> Self {
        let fields = raw.fields;
        Self {
            issue: Issue {
                id: raw.id,
                key: raw.key,
                summary: fields.summary,
                status: fields.status.into(),
                priority: fields.priority,
                assignee: fields.assignee.map(Person::from),
                updated: fields.updated,
                is_mine: false,
                in_sprint: false,
                is_flagged: false,
                impediment: None,
                fields: Fields {
                    kind: fields.issuetype.map(Kind::from),
                    labels: fields.labels,
                    parent: fields.parent.map(|parent| Parent {
                        id: parent.id,
                        key: parent.key,
                        summary: parent.fields.summary,
                    }),
                    due: fields.duedate,
                    reporter: fields.reporter.map(Person::from),
                    creator: fields.creator.map(Person::from),
                    created: fields.created,
                    has_customers: fields.project.as_ref().and_then(RawProject::has_customers),
                    project: fields.project.map(|raw| raw.project),
                    watching: fields.watches,
                    is_locked: false,
                    others: ListValues::new(),
                },
                is_complete: true,
            },
            details_from: None,
            description: fields.description,
            transitions: raw.transitions.map(transitions),
            resolution: None,
            comment_count: fields.comment.as_ref().map_or(0, |page| page.total),
            comments: fields
                .comment
                .into_iter()
                .flat_map(|page| page.comments)
                .map(Comment::from)
                .collect(),
            content: None,
            tabs: None,
            own_comments: OwnComments::default(),
        }
    }
}
