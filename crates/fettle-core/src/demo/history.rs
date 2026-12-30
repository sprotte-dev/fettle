//! What was changed in the made-up issues. One of them has a long history.

use jiff::SignedDuration;

use super::{SHOWCASE, people, statuses};
use crate::{
    issue::{HistoryEntry, HistoryItem, HistoryValue, Person},
    store::{Store, StoreError},
};

/// What Jira would answer when it is asked for the history of an issue.
pub fn of(store: &Store, issue_id: &str) -> Result<Vec<HistoryEntry>, StoreError> {
    let details = store.issue(issue_id)?.ok_or(StoreError::UnknownIssue)?;
    let issue = details.issue;
    let created = issue.fields.created.unwrap_or(issue.updated);
    let [sam, alex, kim] = people();
    let text = |text: &str| value(None, text);

    let priority = issue
        .priority
        .and_then(|priority| value(Some(&priority.id), &priority.name));
    let mut history = vec![
        (
            2,
            &sam,
            vec![item("priority", value(Some("9"), "Not set"), priority)],
        ),
        (
            95,
            &kim,
            vec![item(
                "description",
                text("It does not whistle."),
                text("The water boils, but nobody hears it.\n* The lid is closed"),
            )],
        ),
    ];
    if !issue.fields.labels.is_empty() {
        let labels = text(&issue.fields.labels.join(" "));
        history.push((120, &sam, vec![item("labels", None, labels)]));
    }
    if let Some(assignee) = &issue.assignee {
        history.push((130, &sam, vec![item("assignee", None, person(assignee))]));
    }
    if let Some(due) = issue.fields.due {
        let day = due.to_string();
        let due = value(Some(&day), &format!("{day} 00:00:00.0"));
        history.push((300, &alex, vec![item("duedate", None, due)]));
    }
    if issue_id == SHOWCASE.to_string() {
        history.extend((0..20).map(|index| {
            let points = |points: i64| text(&points.to_string());
            let change = item("Story Points", points(index + 1), points(index + 2));
            (400 + index * 60, &kim, vec![change])
        }));
    }
    let [todo, ..] = statuses();
    if issue.status != todo {
        let status = item(
            "status",
            value(Some(&todo.id), &todo.name),
            value(Some(&issue.status.id), &issue.status.name),
        );
        history.push((46 * 60, &alex, vec![status]));
    }
    Ok(history
        .into_iter()
        .map(|(minutes, author, items)| HistoryEntry {
            id: format!("{issue_id}-{minutes}"),
            author: Some(author.clone()),
            created: created + SignedDuration::from_mins(minutes),
            items,
        })
        // An issue that the user has just created has not been through all of this.
        .filter(|entry| entry.created <= issue.updated)
        .collect())
}

fn item(field: &str, from: Option<HistoryValue>, to: Option<HistoryValue>) -> HistoryItem {
    HistoryItem {
        field: field.into(),
        from,
        to,
    }
}

fn value(id: Option<&str>, text: &str) -> Option<HistoryValue> {
    Some(HistoryValue {
        id: id.map(str::to_owned),
        text: text.into(),
    })
}

fn person(person: &Person) -> Option<HistoryValue> {
    value(Some(&person.id), &person.name)
}
