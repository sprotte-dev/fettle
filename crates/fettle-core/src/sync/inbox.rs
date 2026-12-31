//! Finds out what others have done with the issues that concern the user.

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    iter,
    time::Instant,
};

use futures_util::future::try_join_all;
use jiff::{SignedDuration, Timestamp};

use super::{
    SyncError, Syncer,
    lists::{HIDDEN_INTERVAL, concerns_only_the_request, load_blocks},
    load::minutes_since,
};
use crate::{
    fields::{Field, FieldType},
    inbox::{ChangedField, Event, News, mentions},
    issue::{IssueDetails, Person},
    jira::{
        JiraClient, JiraError, REQUESTS_AT_ONCE,
        fields::{CUSTOM_FIELD, name_in_search},
        history::{Entry, Item, without_brackets},
        search::{IDS_PER_REQUEST, Loaded},
        unless_refused,
    },
    list::ListId,
    store::{StoreError, inbox::InboxUpdate},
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
/// Jira does not accept more in one request for changes.
const MOST_IN_HISTORY: usize = 10;
/// A site can have hundreds of them, and the address of a request must not get too long.
const PEOPLE_PER_SEARCH: usize = 50;
/// More issues with the user in a field than anyone reads news about.
const MOST_NAMING_USER: usize = 500;
/// Issues that seem to be gone need a request each, and the user's changes wait meanwhile.
const MOST_CONFIRMED: usize = 40;

impl Syncer {
    /// Adds everything since the last time to the inbox.
    pub(super) async fn load_inbox(&mut self) -> Result<(), SyncError> {
        let Some(state) = self.store.sync_state()? else {
            return Ok(());
        };
        let started = Timestamp::now();
        let last_checked = self.store.inbox_checked()?;
        let since = match last_checked {
            Some(checked) if checked <= started => checked.max(started - LONGEST_LOOK),
            // The clock of the Mac was ahead, and nobody knows since when. Looking back further than
            // the first time would bring news from before that.
            Some(_) => {
                self.older_comments_read.clear();
                started - FIRST_LOOK
            }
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
        let (people, chosen) = self.interesting_fields()?;
        let jira = &self.jira;
        let news = format!("({following} OR {MENTIONED}) AND updated >= -{minutes}m");
        let (mut issues, naming_user, new) = tokio::try_join!(
            jira.issues(&news),
            naming_user(jira, &people, minutes),
            new_issues(jira, &projects, minutes)
        )?;
        let others: Vec<_> = naming_user
            .into_iter()
            .filter(|id| !issues.iter().any(|details| details.issue.id == *id))
            .collect();
        for ids in others.chunks(IDS_PER_REQUEST) {
            let found = jira.issues(&format!("id in ({})", ids.join(","))).await;
            // One of them can be gone by now.
            issues.extend(unless_refused(found)?.unwrap_or_default());
        }
        let known = &self.older_comments_read;
        let older_comments_read =
            load_older_comments(jira, known, &mut issues, since, minutes).await?;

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
        let user = &state.user.id;
        let others: Vec<&str> = people
            .iter()
            .filter(|field| !chosen.contains(field))
            .filter(|field| {
                issues
                    .iter()
                    .any(|details| has_person(details, field, user))
            })
            .chain(&chosen)
            .map(|field| field.id.as_str())
            .collect();
        // The first request stays on its own, because its events are known by their position.
        let mut history: HashMap<String, Vec<Entry>> = HashMap::new();
        for fields in iter::once(&fields[..]).chain(others.chunks(MOST_IN_HISTORY)) {
            for (id, entries) in jira.history(&ids, fields).await? {
                history.entry(id).or_default().extend(entries);
            }
        }

        let reader = Reader {
            user,
            sprint,
            people: &people,
            chosen: &chosen,
            since: since - CLOCK_TOLERANCE,
        };
        // New issues that Jira could not send before. By now, they can be too old for the search.
        let unsent = self.store.list_state(&ListId::Inbox)?.outdated;
        let late_reader = Reader {
            since: started - LONGEST_LOOK,
            ..reader
        };
        let mut events = Vec::new();
        let mut answered = HashMap::new();
        for details in &issues {
            let id = &details.issue.id;
            let history = history.get(id).map_or(&[][..], Vec::as_slice);
            let is_followed = followed.contains(id) || reader.is_in_chosen_field(details);
            let found = reader.events(details, history, is_followed);
            let is_late = unsent.contains(id);
            let created = is_late.then(|| late_reader.created(details, history));
            let found = found.into_iter().chain(created.flatten());
            events.extend(found.map(|event| (id.clone(), event)));
            let own = details.comments.iter();
            let own = own.filter(|comment| reader.is_user(comment.author.as_ref()));
            if let Some(time) = own.map(|comment| comment.created).max() {
                answered.insert(id.clone(), time);
            }
        }

        let mut new: BTreeSet<String> = new.into_iter().collect();
        new.extend(unsent);
        let new: Vec<String> = new.into_iter().filter(|id| !ids.contains(id)).collect();
        let new = match load_blocks(&self.jira, &new, &self.lists.fields, false).await {
            // The next check tries them again. The news about the others must not wait for that. Only
            // the first look has to be complete, because what comes after it is unread.
            Err(error) if last_checked.is_some() && concerns_only_the_request(&error) => Loaded {
                issues: Vec::new(),
                failed: new,
            },
            loaded => loaded?,
        };
        for details in &new.issues {
            let event = late_reader.created(details, &[]);
            events.extend(event.map(|event| (details.issue.id.clone(), event)));
        }
        issues.extend(new.issues);
        // Most of the issues that mention the user have no news, and nothing would keep them.
        let in_inbox = self.store.list_ids(&ListId::Inbox)?;
        let kept: HashSet<&String> = events.iter().map(|(id, _)| id).chain(&in_inbox).collect();
        issues.retain(|details| kept.contains(&details.issue.id));

        let (changed, alerts) = self.store.save_inbox(&InboxUpdate {
            issues,
            events,
            answered,
            failed: new.failed.into_iter().collect(),
            checked: started,
            oldest: started - LONGEST_LOOK,
            oldest_unread: started - LONGEST_UNREAD,
        })?;
        self.changed.extend(changed);
        self.alerts.extend(alerts);
        self.older_comments_read.extend(older_comments_read);
        self.check_issues().await
    }

    /// The fields for people that a team has added, and all fields that the user has chosen for
    /// lists. Neither contains what every issue has.
    fn interesting_fields(&self) -> Result<(Vec<Field>, Vec<Field>), StoreError> {
        let all = self.store.list_fields()?;
        let people = all
            .iter()
            .map(|choice| &choice.field.field)
            .filter(|field| field.kind.is_person() && field.id.starts_with(CUSTOM_FIELD));
        let people = people.cloned().collect();
        let sprint = self.sprint_field.as_ref().and_then(Option::as_deref);
        let chosen = all
            .into_iter()
            .filter(|choice| choice.is_chosen)
            .map(|choice| choice.field.field)
            .filter(|field| {
                sprint != Some(&field.id)
                    && field.id != ASSIGNEE
                    && !FIELDS.iter().any(|(known, _)| *known == field.id)
            });
        Ok((people, chosen.collect()))
    }

    /// Loads issues with news that are not saved, and from time to time all of them, because no
    /// search tells which ones are gone.
    async fn check_issues(&mut self) -> Result<(), SyncError> {
        let checked = self.lists.checked.get(&ListId::Inbox);
        let is_due = checked.is_none_or(|checked| checked.elapsed() >= HIDDEN_INTERVAL);
        let ids = if is_due {
            self.store.list_ids(&ListId::Inbox)?
        } else {
            self.store.missing_in_inbox(&self.lists.fields)?
        };
        if ids.is_empty() {
            return Ok(());
        }
        let loaded = load_blocks(&self.jira, &ids, &self.lists.fields, false).await?;
        self.changed.extend(self.store.save_issues(&loaded.issues)?);

        // Jira can also leave out issues that still exist, so only a clear answer counts.
        let missing = loaded.gone(&ids);
        let mut gone = Vec::new();
        for id in missing.iter().take(MOST_CONFIRMED) {
            match self.jira.issue(id).await {
                Ok(details) => self.changed.extend(self.store.save_issues(&[details])?),
                Err(JiraError::RequestFailed { status: 404, .. }) => gone.push(*id),
                Err(error) if !concerns_only_the_request(&error) => return Err(error.into()),
                Err(_) => {}
            }
        }
        if !gone.is_empty() {
            // Without a valid login, Jira answers as if no issue existed.
            self.jira.current_user().await?;
            self.changed.extend(self.store.forget_events(&gone)?);
            self.alerts.retain(|alert| !gone.contains(&&alert.issue_id));
        }
        // There can be more of them, and the search can bring them back for a while.
        if is_due && gone.is_empty() {
            self.lists.checked.insert(ListId::Inbox, Instant::now());
        }
        Ok(())
    }
}

/// The search only sends the latest comments. Loads all of them where an older one can be news.
/// Returns the versions of these issues, which are `known` the next time.
async fn load_older_comments(
    jira: &JiraClient,
    known: &HashMap<String, Timestamp>,
    issues: &mut [IssueDetails],
    since: Timestamp,
    minutes: i64,
) -> Result<Vec<(String, Timestamp)>, JiraError> {
    let mut unread: Vec<_> = issues
        .iter_mut()
        .filter(|details| {
            details.comment_count as usize > details.comments.len()
                && known.get(&details.issue.id) != Some(&details.issue.updated)
        })
        .collect();
    let has_new = |details: &IssueDetails| {
        let oldest = details.comments.first();
        oldest.is_some_and(|oldest| oldest.created >= since)
    };
    if !unread.iter().all(|details| has_new(details)) {
        // An edit of an older comment is only news when it mentions the user.
        let jql = format!("{MENTIONED} AND updated >= -{minutes}m");
        let mentioning = jira.issue_ids(&jql).await?;
        unread.retain(|details| has_new(details) || mentioning.contains(&details.issue.id));
    }
    let mut read = Vec::new();
    for block in unread.chunks_mut(REQUESTS_AT_ONCE) {
        let requests = block.iter().map(async |details| {
            // The issue can be gone by now, which must not hide the news about the others.
            unless_refused(jira.comments(&details.issue.id).await)
        });
        let loaded = try_join_all(requests).await?;
        for (details, comments) in block.iter_mut().zip(loaded) {
            if let Some(comments) = comments {
                details.comments = comments;
                read.push((details.issue.id.clone(), details.issue.updated));
            }
        }
    }
    Ok(read)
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

/// The IDs of the issues with recent changes that have the user in one of these fields.
async fn naming_user(
    jira: &JiraClient,
    people: &[Field],
    minutes: i64,
) -> Result<Vec<String>, JiraError> {
    let mut issues = Vec::new();
    let mut blocks: Vec<_> = people.chunks(PEOPLE_PER_SEARCH).collect();
    while let Some(fields) = blocks.pop() {
        let conditions: Vec<_> = fields
            .iter()
            .map(|field| format!("{} = currentUser()", name_in_search(&field.id)))
            .collect();
        let jql = format!(
            "({}) AND updated >= -{minutes}m ORDER BY updated DESC",
            conditions.join(" OR ")
        );
        let found = jira.first_issue_ids(&jql, Some(MOST_NAMING_USER)).await;
        match unless_refused(found)? {
            Some(found) => issues.extend(found.issues),
            // Jira cannot search one of them, which must not hide the news about the others.
            None if fields.len() > 1 => blocks.extend(fields.chunks(fields.len().div_ceil(2))),
            None => {}
        }
    }
    issues.sort();
    issues.dedup();
    Ok(issues)
}

fn has_person(details: &IssueDetails, field: &Field, id: &str) -> bool {
    let value = details.other_value(&field.id);
    value.is_some_and(|value| value.people().iter().any(|person| person.id == id))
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
    /// All fields for people that a team has added.
    people: &'a [Field],
    /// The fields that the user has chosen for lists.
    chosen: &'a [Field],
    since: Timestamp,
}

impl Reader<'_> {
    fn is_user(&self, person: Option<&Person>) -> bool {
        person.is_some_and(|person| person.id == self.user)
    }

    /// The user cares about a field that they have chosen for lists, so an issue that has them in
    /// there is one of theirs.
    fn is_in_chosen_field(&self, details: &IssueDetails) -> bool {
        self.chosen
            .iter()
            .any(|field| has_person(details, field, self.user))
    }

    /// What others have done. About an issue that the user does not follow, only being mentioned
    /// or entered counts.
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
                let (part, news) = match self.change(item) {
                    Some(news) => (index.to_string(), news),
                    // A field with several values can have a change for each. They share this ID.
                    None => (item.field_id.clone()?, self.field_change(details, item)?),
                };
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
                    id: format!("change:{}:{part}", entry.id),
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
        let was_entered = |field: &Field| {
            let mut items = history.iter().flat_map(|entry| &entry.items);
            items.any(|item| item.field_id.as_ref() == Some(&field.id) && self.enters_user(item))
        };
        let user_as = self
            .people
            .iter()
            .find(|field| has_person(details, field, self.user) && !was_entered(field));
        let news = News::Created {
            user_as: user_as.map(|field| field.name.clone()),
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

    /// Whether the user is in there now and was not before.
    fn enters_user(&self, item: &Item) -> bool {
        // Jira writes several people as "[1, 2]", and those of a service project as "1, 2".
        let has_user = |ids: &Option<String>| {
            let ids = ids.as_deref().unwrap_or_default();
            without_brackets(ids).split(", ").any(|id| id == self.user)
        };
        has_user(&item.to) && !has_user(&item.from)
    }

    fn field_change(&self, details: &IssueDetails, item: &Item) -> Option<News> {
        let id = item.field_id.as_deref()?;
        let is_meant = |field: &&Field| field.id == id;
        if let Some(field) = self.people.iter().find(is_meant)
            && self.enters_user(item)
            // Someone can have undone it since then.
            && has_person(details, field, self.user)
        {
            return Some(News::Entered {
                field: field.name.clone(),
            });
        }
        let field = self.chosen.iter().find(is_meant)?;
        // Jira writes days in American English, some IDs into the text, and one change for every
        // version that comes or goes.
        let is_readable = field.kind.is_person()
            || matches!(
                field.kind,
                FieldType::Number | FieldType::Text | FieldType::Choice | FieldType::Choices
            );
        let mut to = item.to_name.as_deref().filter(|_| is_readable);
        if field.kind.has_several() {
            to = to.map(without_brackets);
        }
        let to = to.filter(|text| !text.is_empty());
        Some(News::FieldChanged {
            field: field.name.clone(),
            to: to.map(str::to_owned),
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
