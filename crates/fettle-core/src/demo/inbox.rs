//! What the made-up colleagues have done lately.

use std::collections::HashMap;

use jiff::{SignedDuration, Timestamp};
use serde_json::{Value, json};

use super::{SHOWCASE, me, people};
use crate::{
    inbox::{ChangedField, Event, News},
    issue::IssueDetails,
    store::{Store, StoreError, inbox::InboxUpdate},
};

/// The latest comment on this issue mentions the user.
pub(super) const MENTIONED: usize = 8;

pub(super) fn mention() -> Value {
    json!({ "type": "doc", "version": 1, "content": [{ "type": "paragraph", "content": [
        { "type": "mention", "attrs": { "id": me().id, "text": "@Demo Person" } },
        { "type": "text", "text": " Which one do you mean, the green or the blue one?" },
    ] }] })
}

pub(super) fn fill(
    store: &mut Store,
    issues: &[IssueDetails],
    now: Timestamp,
) -> Result<(), StoreError> {
    let event = |person: usize, minutes: i64, is_for_user: bool, news: News| Event {
        id: format!("demo:{person}:{minutes}"),
        created: now - SignedDuration::from_mins(minutes),
        author: Some(people()[person].clone()),
        is_for_user,
        is_read: false,
        news,
    };
    let changed = |field, from: &str, to: &str| News::Changed {
        field,
        from: Some(from.into()),
        to: Some(to.into()),
    };
    let assigned = |to: &str, to_user| News::Assigned {
        to: Some(to.into()),
        to_user,
        from_user: false,
    };
    let status = ChangedField::Status;

    // The first ones count as read.
    let read = [
        (15, event(2, 1700, false, changed(status, "To do", "Done"))),
        (22, event(0, 2900, true, assigned("Demo Person", true))),
        (12, event(1, 4300, false, assigned("Kim Kettle", false))),
    ];
    let mut unread = vec![
        (2, event(0, 25, true, assigned("Demo Person", true))),
        (
            MENTIONED,
            event(1, 190, true, changed(status, "To do", "In progress")),
        ),
        (
            5,
            event(
                2,
                70,
                false,
                News::Created {
                    assigns_user: false,
                    mentions_user: false,
                    user_as: None,
                },
            ),
        ),
        (
            17,
            event(
                1,
                95,
                true,
                News::Entered {
                    field: "Reviewer".into(),
                },
            ),
        ),
        (
            10,
            event(
                2,
                132,
                false,
                News::FieldChanged {
                    field: "Reviewer".into(),
                    to: Some(people()[0].name.clone()),
                },
            ),
        ),
        (
            10,
            event(
                2,
                130,
                false,
                changed(ChangedField::Due, "2027-01-08", "2027-01-15"),
            ),
        ),
        (
            10,
            event(
                2,
                131,
                false,
                changed(ChangedField::Priority, "Medium", "High"),
            ),
        ),
    ];
    unread.extend(comments(issues, SHOWCASE, 2));
    unread.extend(comments(issues, MENTIONED, 1));

    for events in [read.into(), unread] {
        let events = events.into_iter();
        store.save_inbox(&InboxUpdate {
            issues: Vec::new(),
            events: events
                .map(|(number, event)| (number.to_string(), event))
                .collect(),
            answered: HashMap::new(),
            failed: Default::default(),
            checked: now,
            oldest: Timestamp::MIN,
            oldest_unread: Timestamp::MIN,
        })?;
    }
    Ok(())
}

/// The latest comments on the issue as news.
fn comments(
    issues: &[IssueDetails],
    number: usize,
    count: usize,
) -> impl Iterator<Item = (usize, Event)> {
    let comments = issues[number - 1].comments.iter().rev().take(count);
    comments.map(move |comment| (number, Event::comment(comment, &me().id, true)))
}
