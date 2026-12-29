//! Finds out what others have done with the issues that concern the user.

use std::collections::{HashMap, HashSet};

use jiff::{SignedDuration, Timestamp};

use super::{
    SyncError, Syncer,
    lists::{load_blocks, not_in},
    load::minutes_since,
};
use crate::{
    inbox::{ChangedField, Event, News, mentions},
    issue::{IssueDetails, Person},
    jira::{
        JiraClient, JiraError,
        history::{Entry, Item},
        unless_refused,
    },
    store::inbox::InboxUpdate,
};

/// How far the first look goes back.
const FIRST_LOOK: SignedDuration = SignedDuration::from_hours(7 * 24);
/// How long read news stay, and how far Fettle catches up after a long break.
const LONGEST_LOOK: SignedDuration = SignedDuration::from_hours(30 * 24);
/// Whoever does not read news for so long never will.
const LONGEST_UNREAD: SignedDuration = SignedDuration::from_hours(90 * 24);
/// The clocks of the Mac and of Jira can differ. Known events are not added again.
const CLOCK_TOLERANCE: SignedDuration = SignedDuration::from_hours(1);
/// More new issues than anyone reads.
const MOST_NEW_ISSUES: usize = 200;

const MENTIONED: &str = "text ~ currentUser()";
const FIELDS: [(&str, ChangedField); 6] = [
    ("status", ChangedField::Status),
    ("priority", ChangedField::Priority),
    ("duedate", ChangedField::Due),
    ("summary", ChangedField::Summary),
    ("description", ChangedField::Description),
    ("attachment", ChangedField::Attachment),
];
const ASSIGNEE: &str = "assignee";

impl Syncer {
    /// Adds everything since the last time to the inbox.
    pub(super) async fn load_inbox(&mut self) -> Result<(), SyncError> {
        let Some(state) = self.store.sync_state()? else {
            return Ok(());
        };
        let started = Timestamp::now();
        let since = match self.store.inbox_checked()? {
            // The clock of the Mac may have been set back.
            Some(checked) => checked.min(started).max(started - LONGEST_LOOK),
            None => started - FIRST_LOOK,
        };
        let minutes = minutes_since(since, started);

        let (following, followed) = followed(&self.jira, minutes).await?;
        let projects: Vec<String> = self
            .store
            .projects()?
            .into_iter()
            .filter(|choice| choice.is_chosen)
            .map(|choice| choice.project.id)
            .collect();
        let jira = &self.jira;
        let news = format!("({following} OR {MENTIONED}) AND updated >= -{minutes}m");
        let (mut issues, new) =
            tokio::try_join!(jira.issues(&news), new_issues(jira, &projects, minutes))?;
        for details in &mut issues {
            // The search only sends the latest comments.
            let has_more = details.comment_count as usize > details.comments.len();
            if has_more
                && details
                    .comments
                    .first()
                    .is_some_and(|oldest| oldest.created >= since)
            {
                details.comments = jira.comments(&details.issue.id).await?;
            }
        }

        let ids: Vec<String> = issues
            .iter()
            .map(|details| details.issue.id.clone())
            .collect();
        let sprint = self.sprint_field.as_ref().and_then(Option::as_deref);
        let fields: Vec<&str> = FIELDS
            .iter()
            .map(|(id, _)| *id)
            .chain([ASSIGNEE])
            .chain(sprint)
            .collect();
        let history = if ids.is_empty() {
            HashMap::new()
        } else {
            jira.history(&ids, &fields).await?
        };

        let reader = Reader {
            user: &state.user.id,
            sprint,
            since: since - CLOCK_TOLERANCE,
        };
        let mut events = Vec::new();
        let mut answered = HashMap::new();
        for details in &issues {
            let id = &details.issue.id;
            let history = history.get(id).map_or(&[][..], Vec::as_slice);
            let is_followed = followed.contains(id);
            let found = reader.events(details, history, is_followed);
            events.extend(found.into_iter().map(|event| (id.clone(), event)));
            let own = details.comments.iter();
            let own = own.filter(|comment| reader.is_user(comment.author.as_ref()));
            if let Some(time) = own.map(|comment| comment.created).max() {
                answered.insert(id.clone(), time);
            }
        }

        let new: Vec<String> = new.into_iter().filter(|id| !ids.contains(id)).collect();
        let new = load_blocks(&self.jira, &new, &self.lists.fields, false).await?;
        for details in &new {
            let event = reader.created(details, &[]);
            events.extend(event.map(|event| (details.issue.id.clone(), event)));
        }
        issues.extend(new);
        // Most of the issues that mention the user have no news, and nothing would keep them.
        let with_events: HashSet<&String> = events.iter().map(|(id, _)| id).collect();
        issues.retain(|details| with_events.contains(&details.issue.id));

        let (changed, alerts) = self.store.save_inbox(&InboxUpdate {
            issues,
            events,
            answered,
            checked: started,
            oldest: started - LONGEST_LOOK,
            oldest_unread: started - LONGEST_UNREAD,
        })?;
        self.changed.extend(changed);
        self.alerts.extend(alerts);
        self.load_missing().await
    }

    async fn load_missing(&mut self) -> Result<(), SyncError> {
        let missing = self.store.missing_in_inbox()?;
        if missing.is_empty() {
            return Ok(());
        }
        let issues = load_blocks(&self.jira, &missing, &self.lists.fields, false).await?;
        self.changed.extend(self.store.save_issues(&issues)?);
        let gone = not_in(&missing, &issues);
        if !gone.is_empty() {
            self.changed.extend(self.store.forget_events(&gone)?);
        }
        Ok(())
    }
}

/// The condition for issues that the user follows, and those of them with recent changes.
async fn followed(jira: &JiraClient, minutes: i64) -> Result<(String, HashSet<String>), SyncError> {
    let following = format!(
        "assignee = currentUser() OR reporter = currentUser() \
         OR assignee changed from currentUser() after \"-{minutes}m\""
    );
    let find = async |following: &str| {
        let jql = format!("({following}) AND updated >= -{minutes}m");
        jira.issue_ids(&jql).await
    };
    let with_watched = format!("{following} OR watcher = currentUser()");
    let (following, found) = match unless_refused(find(&with_watched).await)? {
        Some(found) => (with_watched, found),
        // The administrators can turn off watching.
        None => {
            let found = find(&following).await?;
            (following, found)
        }
    };
    Ok((following, found.into_iter().collect()))
}

/// The latest issues that someone has created in one of the projects.
async fn new_issues(
    jira: &JiraClient,
    projects: &[String],
    minutes: i64,
) -> Result<Vec<String>, JiraError> {
    let find = async |projects: &[String]| {
        let jql = format!(
            "project in ({}) AND created >= -{minutes}m ORDER BY created DESC",
            projects.join(",")
        );
        unless_refused(jira.first_issue_ids(&jql, Some(MOST_NEW_ISSUES)).await)
    };
    if projects.is_empty() {
        return Ok(Vec::new());
    }
    if let Some(found) = find(projects).await? {
        return Ok(found.issues);
    }
    // One of them is gone, and must not hide the news of the others.
    let mut issues = Vec::new();
    for project in projects {
        let found = find(std::slice::from_ref(project)).await?;
        issues.extend(found.into_iter().flat_map(|found| found.issues));
    }
    Ok(issues)
}

/// Decides what is news for the user.
struct Reader<'a> {
    user: &'a str,
    /// The field with the sprints.
    sprint: Option<&'a str>,
    since: Timestamp,
}

impl Reader<'_> {
    fn is_user(&self, person: Option<&Person>) -> bool {
        person.is_some_and(|person| person.id == self.user)
    }

    /// What others have done. About an issue that the user does not follow, only being mentioned
    /// counts.
    fn events(&self, details: &IssueDetails, history: &[Entry], is_followed: bool) -> Vec<Event> {
        let issue = &details.issue;
        let is_own =
            self.is_user(issue.assignee.as_ref()) || self.is_user(issue.fields.reporter.as_ref());
        let created = self.created(details, history);
        let comments = details
            .comments
            .iter()
            .map(|comment| Event::comment(comment, self.user, is_own));
        let edited = details
            .comments
            .iter()
            .filter_map(|comment| Event::edited_comment(comment, self.user));
        let changes = history.iter().flat_map(|entry| {
            let items = entry.items.iter().enumerate();
            items.filter_map(move |(index, item)| {
                let news = self.change(item)?;
                let is_for_user = match news {
                    News::Assigned {
                        to_user, from_user, ..
                    } => to_user || from_user,
                    News::Changed {
                        field: ChangedField::Status,
                        ..
                    } => is_own,
                    _ => news.is_urgent(),
                };
                Some(Event {
                    id: format!("change:{}:{index}", entry.id),
                    created: entry.created,
                    author: entry.author.clone(),
                    is_for_user,
                    is_read: false,
                    news,
                })
            })
        });
        created
            .into_iter()
            .chain(comments)
            .chain(edited)
            .chain(changes)
            .filter(|event| event.created >= self.since)
            .filter(|event| !self.is_user(event.author.as_ref()))
            .filter(|event| is_followed || event.news.is_urgent())
            .collect()
    }

    /// `None` when the issue is not new or comes from the user.
    fn created(&self, details: &IssueDetails, history: &[Entry]) -> Option<Event> {
        let issue = &details.issue;
        let created = issue.fields.created.filter(|time| *time >= self.since)?;
        let author = issue.fields.creator.clone();
        let author = author.or_else(|| issue.fields.reporter.clone());
        if self.is_user(author.as_ref()) {
            return None;
        }
        // What was added later has an event of its own.
        let later: Vec<News> = history
            .iter()
            .flat_map(|entry| &entry.items)
            .filter_map(|item| self.change(item))
            .collect();
        let was_assigned = later
            .iter()
            .any(|news| matches!(news, News::Assigned { .. }));
        let news = News::Created {
            assigns_user: !was_assigned && self.is_user(issue.assignee.as_ref()),
            mentions_user: !later.contains(&News::Mentioned)
                && details
                    .description
                    .as_ref()
                    .is_some_and(|text| mentions(text, self.user)),
        };
        Some(Event {
            id: format!("created:{}", issue.id),
            created,
            author,
            is_for_user: news.is_urgent(),
            is_read: false,
            news,
        })
    }

    fn change(&self, item: &Item) -> Option<News> {
        let id = item.field_id.as_deref()?;
        if id == ASSIGNEE {
            let is_user = |id: &Option<String>| id.as_deref() == Some(self.user);
            return Some(News::Assigned {
                to: item.to_name.clone(),
                to_user: is_user(&item.to),
                from_user: is_user(&item.from),
            });
        }
        let known = FIELDS.iter().find(|(known, _)| *known == id);
        let field = match known {
            Some((_, field)) => *field,
            None if self.sprint == Some(id) => ChangedField::Sprint,
            None => return None,
        };
        let not_empty = |text: &Option<String>| text.clone().filter(|text| !text.is_empty());
        let (from, to) = match field {
            // Only the ID is a plain day.
            ChangedField::Due => (not_empty(&item.from), not_empty(&item.to)),
            ChangedField::Description => {
                let mention = format!("[~accountid:{}]", self.user);
                let names_user = |text: &Option<String>| {
                    text.as_ref().is_some_and(|text| text.contains(&mention))
                };
                if names_user(&item.to_name) && !names_user(&item.from_name) {
                    return Some(News::Mentioned);
                }
                (None, None)
            }
            _ => (not_empty(&item.from_name), not_empty(&item.to_name)),
        };
        Some(News::Changed { field, from, to })
    }
}
