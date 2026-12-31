//! What others have done, from a simulated Jira.

use fettle_core::{
    change::{Draft, DraftField},
    inbox::{ChangedField, InboxItem, News},
    jira::JiraError,
    list::ListId,
    sync::{SyncError, Syncer, account::log_out},
};
use jiff::{SignedDuration, Timestamp};
use serde_json::{Value, json};

use crate::{
    fake_jira::{FakeIssue, FakeJira, ME, PROJECT, SAM, Setup, mine},
    lists::{load_all, someone_elses, state},
    setup::TestVault,
    sync,
};

fn minutes_ago(minutes: i64) -> Timestamp {
    Timestamp::now() - SignedDuration::from_mins(minutes)
}

fn text(text: &str) -> Value {
    json!({ "type": "doc", "content": [
        { "type": "paragraph", "content": [{ "type": "text", "text": text }] },
    ] })
}

fn mention() -> Value {
    json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [
        { "type": "mention", "attrs": { "id": ME, "text": "@Demo" } },
        { "type": "text", "text": " look" },
    ] }] })
}

fn comment(id: &str, by: &str, minutes: i64, body: Value) -> Value {
    json!({ "id": id, "by": by, "created": minutes_ago(minutes).to_string(), "body": body })
}

fn change(id: &str, by: &str, minutes: i64, items: Value) -> Value {
    json!({
        "id": id, "author": { "accountId": by, "displayName": "Sam Potter" },
        "created": minutes_ago(minutes).as_millisecond(), "items": items,
    })
}

fn new_status() -> Value {
    json!({
        "field": "status", "fieldId": "status",
        "from": "1", "fromString": "To Do", "to": "2", "toString": "In Progress",
    })
}

fn new_assignee(from: Option<&str>, to: Option<&str>) -> Value {
    json!({
        "field": "assignee", "fieldId": "assignee",
        "from": from, "fromString": from, "to": to, "toString": to,
    })
}

/// The inbox has been filled for the first time.
async fn started(jira: FakeJira) -> (Setup, Syncer) {
    let setup = Setup::new(jira).await;
    let mut syncer = setup.syncer();
    next_round(&mut syncer).await;
    assert!(syncer.take_alerts().is_empty());
    (setup, syncer)
}

async fn next_round(syncer: &mut Syncer) {
    sync(syncer).await;
    load_all(syncer, None).await;
}

fn inbox(setup: &Setup) -> Vec<InboxItem> {
    setup.store().inbox().unwrap()
}

/// The IDs of the events of the only issue in the inbox, and whether they are for the user.
fn only(setup: &Setup) -> Vec<(String, bool)> {
    let inbox = inbox(setup);
    assert_eq!(inbox.len(), 1);
    let events = inbox[0].events.iter();
    events
        .map(|event| (event.id.clone(), event.is_for_user))
        .collect()
}

fn event(id: &str, is_for_user: bool) -> (String, bool) {
    (id.to_owned(), is_for_user)
}

#[tokio::test]
async fn collects_what_others_have_done_with_an_issue_of_the_user() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1)],
        ..Default::default()
    })
    .await;
    assert!(inbox(&setup).is_empty());

    setup.change(|jira| {
        let issue = &mut jira.issues[0];
        issue.changed = true;
        issue.comments = vec![
            comment("5", SAM, 4, text("The first line\nand more")),
            comment("6", SAM, 1, mention()),
        ];
        let due = json!({
            "fieldId": "duedate", "from": null, "fromString": null,
            "to": "2027-01-14", "toString": "2027-01-14 00:00:00.0",
        });
        let rank = json!({ "field": "Rank", "toString": "Ranked higher" });
        issue.history = vec![
            change("7", SAM, 3, json!([rank, new_status()])),
            change("8", SAM, 2, json!([due])),
            change("9", ME, 2, json!([new_status()])),
        ];
    });
    next_round(&mut syncer).await;

    assert_eq!(
        only(&setup),
        [
            event("comment:5", true),
            event("change:7:0", true),
            event("change:8:0", false),
            event("comment:6", true),
        ]
    );
    let events = &inbox(&setup)[0].events;
    assert!(events.iter().all(|event| !event.is_read));
    assert_eq!(events[0].author.as_ref().unwrap().name, "Sam Potter");
    assert_eq!(
        events[0].news,
        News::Comment {
            comment_id: "5".into(),
            text: "The first line and more".into(),
            mentions_user: false,
        }
    );
    assert_eq!(
        events[2].news,
        News::Changed {
            field: ChangedField::Due,
            from: None,
            to: Some("2027-01-14".into()),
        }
    );
    // Only the mention is worth an interruption.
    let alerts = syncer.take_alerts();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].event.id, "comment:6");
    assert_eq!(alerts[0].key, "DEMO-1");

    // Jira finds the issue again for some minutes.
    next_round(&mut syncer).await;
    assert_eq!(only(&setup).len(), 4);
    assert!(syncer.take_alerts().is_empty());
}

#[tokio::test]
async fn the_first_look_counts_as_read() {
    let (setup, _) = started(FakeJira {
        issues: vec![FakeIssue {
            changed: true,
            comments: vec![
                comment("4", SAM, 60 * 24 * 9, mention()),
                comment("5", SAM, 60 * 24, mention()),
            ],
            ..mine(1)
        }],
        ..Default::default()
    })
    .await;

    assert_eq!(only(&setup), [event("comment:5", true)]);
    assert!(inbox(&setup)[0].events[0].is_read);
}

#[tokio::test]
async fn a_mention_counts_everywhere_and_other_news_only_for_followed_issues() {
    let watched = FakeIssue {
        is_watched: true,
        ..someone_elses(2)
    };
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![someone_elses(1), watched],
        ..Default::default()
    })
    .await;

    setup.change(|jira| {
        for issue in &mut jira.issues {
            issue.changed = true;
            issue.comments = vec![
                comment(&format!("{}1", issue.id), SAM, 2, text("Hello")),
                comment(&format!("{}2", issue.id), SAM, 1, mention()),
            ];
            issue.history = vec![change(&issue.id.to_string(), SAM, 2, json!([new_status()]))];
        }
    });
    next_round(&mut syncer).await;

    let found: Vec<_> = inbox(&setup)
        .into_iter()
        .map(|item| {
            let events = item.events.into_iter();
            let events: Vec<_> = events.map(|event| (event.id, event.is_for_user)).collect();
            (item.issue.id, events)
        })
        .collect();
    assert!(found.contains(&("1".into(), vec![event("comment:12", true)])));
    let (_, watched) = found.iter().find(|(id, _)| id == "2").unwrap();
    assert_eq!(watched.len(), 3);
    assert_eq!(
        watched
            .iter()
            .filter(|(_, is_for_user)| *is_for_user)
            .count(),
        1
    );
    // The news keep the issues saved, so that they open at once.
    assert_eq!(setup.saved_ids(), ["1", "2"]);
}

#[tokio::test]
async fn tells_when_an_issue_comes_to_the_user_or_leaves() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1), mine(2)],
        ..Default::default()
    })
    .await;

    setup.change(|jira| {
        jira.issues[0].changed = true;
        jira.issues[0].history = vec![
            change("5", SAM, 3, json!([new_assignee(Some(ME), Some(SAM))])),
            change("6", SAM, 1, json!([new_assignee(Some(SAM), Some(ME))])),
        ];
    });
    next_round(&mut syncer).await;

    assert_eq!(
        only(&setup),
        [event("change:5:0", true), event("change:6:0", true)]
    );
    let alerts = syncer.take_alerts();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].event.id, "change:6:0");
}

const REVIEWER: &str = "customfield_7";
const POINTS: &str = "customfield_8";
const VERSIONS: &str = "customfield_9";

fn with_fields(issues: Vec<FakeIssue>) -> FakeJira {
    FakeJira {
        issues,
        custom_fields: vec![
            (REVIEWER, "Reviewer", "multiuserpicker"),
            (POINTS, "Story points", "float"),
            (VERSIONS, "Planned for", "multiversion"),
        ],
        ..Default::default()
    }
}

fn reviewed_by(ids: &[&str]) -> Value {
    let people = ids
        .iter()
        .map(|id| json!({ "accountId": id, "displayName": id }));
    json!({ REVIEWER: people.collect::<Vec<_>>() })
}

fn new_reviewers(from: Option<&str>, to: &str) -> Value {
    json!({
        "fieldId": REVIEWER, "from": from, "fromString": from, "to": to, "toString": "[Kim, Sam]",
    })
}

#[tokio::test]
async fn being_entered_in_a_field_for_people_counts_everywhere() {
    let (setup, mut syncer) = started(with_fields(vec![someone_elses(1), someone_elses(2)])).await;

    setup.change(|jira| {
        for issue in &mut jira.issues {
            issue.changed = true;
            issue.comments = vec![comment(&issue.id.to_string(), SAM, 1, text("Hello"))];
        }
        let with_user = format!("[{SAM}, {ME}]");
        jira.issues[0].fields = reviewed_by(&[SAM, ME]);
        jira.issues[0].history = vec![
            change(
                "5",
                SAM,
                4,
                json!([new_reviewers(None, &format!("[{SAM}]"))]),
            ),
            change(
                "6",
                SAM,
                3,
                json!([new_reviewers(Some(&format!("[{SAM}]")), &with_user)]),
            ),
            // They were in there before.
            change(
                "7",
                SAM,
                2,
                json!([new_reviewers(Some(&with_user), &format!("[{ME}]"))]),
            ),
        ];
        jira.issues[1].fields = reviewed_by(&[SAM]);
        jira.issues[1].history = vec![change(
            "8",
            ME,
            2,
            json!([new_reviewers(None, &format!("[{SAM}]"))]),
        )];
    });
    next_round(&mut syncer).await;

    assert_eq!(only(&setup), [event("change:6:customfield_7", true)]);
    let entered = News::Entered {
        field: "Reviewer".into(),
    };
    assert_eq!(inbox(&setup)[0].events[0].news, entered);
    let alerts = syncer.take_alerts();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].key, "DEMO-1");
}

#[tokio::test]
async fn finds_a_new_field_for_people_after_a_start_even_next_to_one_without_search() {
    let (setup, syncer) = started(with_fields(vec![someone_elses(1)])).await;
    drop(syncer);

    setup.change(|jira| {
        jira.custom_fields.extend([
            ("customfield_11", "QA engineer", "userpicker"),
            ("customfield_12", "Broken", "userpicker"),
        ]);
        jira.unsearchable = Some("cf[12]");
        let issue = &mut jira.issues[0];
        issue.changed = true;
        issue.fields = json!({ "customfield_11": { "accountId": ME, "displayName": "Demo" } });
        let entered = json!({ "fieldId": "customfield_11", "from": null, "to": ME });
        let undone = json!({ "fieldId": REVIEWER, "from": null, "to": format!("[{ME}]") });
        issue.history = vec![change("5", SAM, 1, json!([entered, undone]))];
    });
    let mut syncer = setup.syncer();
    next_round(&mut syncer).await;

    assert_eq!(only(&setup), [event("change:5:customfield_11", true)]);
}

#[tokio::test]
async fn a_new_issue_can_name_the_user_as_reviewer_from_the_start() {
    let (setup, mut syncer) = started(with_fields(Vec::new())).await;

    setup.change(|jira| {
        let mut fields = reviewed_by(&[ME]);
        fields["created"] = json!(minutes_ago(1).to_string());
        fields["creator"] = json!({ "accountId": SAM, "displayName": "Sam Potter" });
        jira.issues = vec![FakeIssue {
            changed: true,
            fields,
            ..someone_elses(1)
        }];
    });
    next_round(&mut syncer).await;

    assert_eq!(only(&setup), [event("created:1", true)]);
    let News::Created { user_as, .. } = &inbox(&setup)[0].events[0].news else {
        panic!("it is new");
    };
    assert_eq!(user_as.as_deref(), Some("Reviewer"));
}

#[tokio::test]
async fn follows_what_the_user_has_chosen_for_lists() {
    let (setup, mut syncer) = started(with_fields(vec![mine(1), someone_elses(2)])).await;
    let changes = |setup: &Setup, id: &str| {
        setup.change(|jira| {
            for issue in &mut jira.issues {
                issue.changed = true;
                issue.fields = reviewed_by(&[ME]);
                let points = json!({ "fieldId": POINTS, "fromString": "3", "toString": "5" });
                let version = |to: &str| json!({ "fieldId": VERSIONS, "to": to, "toString": to });
                let id = format!("{id}{}", issue.id);
                let items = json!([points, version("Autumn"), version("Winter"), new_status()]);
                issue.history = vec![change(&id, SAM, 1, items)];
            }
        });
    };
    let found = |setup: &Setup| {
        let events = inbox(setup).into_iter().flat_map(|item| item.events);
        let mut ids: Vec<_> = events.map(|event| event.id).collect();
        ids.sort();
        ids
    };

    changes(&setup, "a");
    next_round(&mut syncer).await;
    assert_eq!(found(&setup), ["change:a1:0"]);

    for id in [REVIEWER, POINTS, VERSIONS] {
        setup.store().choose_field(id, true).unwrap();
    }
    changes(&setup, "b");
    next_round(&mut syncer).await;

    let of = |issue: u64| ["0", POINTS, VERSIONS].map(|field| format!("change:b{issue}:{field}"));
    let expected = [vec!["change:a1:0".to_owned()], of(1).into(), of(2).into()].concat();
    assert_eq!(found(&setup), expected);
    let events = inbox(&setup).into_iter().flat_map(|item| item.events);
    let changed: Vec<_> = events
        .filter_map(|event| match event.news {
            News::FieldChanged { field, to } => Some((event.is_for_user, field, to)),
            _ => None,
        })
        .take(2)
        .collect();
    assert_eq!(
        changed,
        [
            (false, "Story points".to_owned(), Some("5".to_owned())),
            (false, "Planned for".to_owned(), None),
        ]
    );
    assert!(syncer.take_alerts().is_empty());
}

#[tokio::test]
async fn tells_who_reviews_an_issue_of_the_user_now() {
    let (setup, mut syncer) = started(with_fields(vec![mine(1)])).await;
    setup.store().choose_field(REVIEWER, true).unwrap();

    setup.change(|jira| {
        let issue = &mut jira.issues[0];
        issue.changed = true;
        issue.fields = reviewed_by(&[SAM]);
        issue.history = vec![change(
            "5",
            SAM,
            1,
            json!([new_reviewers(None, &format!("[{SAM}]"))]),
        )];
    });
    next_round(&mut syncer).await;

    assert_eq!(only(&setup), [event("change:5:customfield_7", false)]);
    let news = News::FieldChanged {
        field: "Reviewer".into(),
        to: Some("Kim, Sam".into()),
    };
    assert_eq!(inbox(&setup)[0].events[0].news, news);
}

#[tokio::test]
async fn shows_new_issues_of_chosen_projects_and_those_for_the_user() {
    let (setup, mut syncer) = started(FakeJira::default()).await;
    let project = PROJECT.to_string();
    setup.store().choose_project(&project, true).unwrap();

    setup.change(|jira| {
        let new = |issue: FakeIssue, by: &str| FakeIssue {
            changed: true,
            fields: json!({
                "created": minutes_ago(1).to_string(),
                "reporter": { "accountId": by, "displayName": by },
            }),
            ..issue
        };
        jira.issues = vec![
            new(someone_elses(1), SAM),
            new(mine(2), SAM),
            new(someone_elses(3), ME),
            FakeIssue {
                project: 11,
                ..new(someone_elses(4), SAM)
            },
        ];
    });
    next_round(&mut syncer).await;

    let mut found: Vec<_> = inbox(&setup)
        .into_iter()
        .map(|item| (item.issue.id, item.events[0].is_for_user))
        .collect();
    found.sort();
    assert_eq!(found, [event("1", false), event("2", true)]);
    assert_eq!(syncer.take_alerts().len(), 1);
}

#[tokio::test]
async fn notices_a_mention_in_a_changed_description() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1)],
        ..Default::default()
    })
    .await;
    let description = |from: &str, to: &str| {
        json!([{
            "fieldId": "description", "from": null, "to": null, "fromString": from, "toString": to,
        }])
    };

    setup.change(|jira| {
        jira.issues[0].changed = true;
        jira.issues[0].history = vec![
            change("5", SAM, 3, description("Tea", "[~accountid:me] Tea")),
            change(
                "6",
                SAM,
                2,
                description("[~accountid:me] Tea", "[~accountid:me] Milk"),
            ),
        ];
    });
    next_round(&mut syncer).await;

    let events = &inbox(&setup)[0].events;
    assert_eq!(events[0].news, News::Mentioned);
    assert_eq!(
        events[1].news,
        News::Changed {
            field: ChangedField::Description,
            from: None,
            to: None,
        }
    );
}

#[tokio::test]
async fn an_answer_of_the_user_reads_what_was_before_it() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1)],
        ..Default::default()
    })
    .await;
    setup.change(|jira| {
        jira.issues[0].changed = true;
        jira.issues[0].comments = vec![comment("5", SAM, 9, mention())];
    });
    next_round(&mut syncer).await;
    assert_eq!(syncer.take_alerts().len(), 1);

    setup.change(|jira| {
        jira.issues[0].changed = true;
        jira.issues[0].comments.extend([
            comment("6", SAM, 8, mention()),
            comment("7", ME, 7, text("Done")),
            comment("8", SAM, 6, text("Thanks")),
        ]);
    });
    next_round(&mut syncer).await;

    let events = &inbox(&setup)[0].events;
    let read: Vec<_> = events.iter().map(|event| event.is_read).collect();
    assert_eq!(read, [true, true, false]);
    assert!(syncer.take_alerts().is_empty());
}

#[tokio::test]
async fn an_answer_counts_only_once() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1)],
        ..Default::default()
    })
    .await;
    setup.change(|jira| {
        jira.issues[0].changed = true;
        jira.issues[0].comments = vec![
            comment("5", SAM, 9, mention()),
            comment("6", ME, 8, text("Done")),
        ];
    });
    next_round(&mut syncer).await;
    assert!(inbox(&setup)[0].events[0].is_read);

    // The user wants to keep it as a reminder.
    let ids = ["comment:5".into()];
    setup.store().mark_events(&ids, false).unwrap();
    next_round(&mut syncer).await;
    assert!(!inbox(&setup)[0].events[0].is_read);

    setup.change(|jira| {
        jira.issues[0].changed = true;
        jira.issues[0]
            .comments
            .push(comment("7", ME, 1, text("Really done")));
    });
    next_round(&mut syncer).await;
    assert!(inbox(&setup)[0].events[0].is_read);
}

#[tokio::test]
async fn notices_a_mention_that_an_edit_has_added() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1), someone_elses(2)],
        ..Default::default()
    })
    .await;
    setup.change(|jira| {
        jira.issues[0].changed = true;
        jira.issues[0].comments = vec![
            comment("5", SAM, 9, text("Look")),
            comment("6", SAM, 8, mention()),
        ];
    });
    next_round(&mut syncer).await;
    assert_eq!(syncer.take_alerts().len(), 1);

    setup.change(|jira| {
        for issue in &mut jira.issues {
            issue.changed = true;
        }
        // The second one has mentioned the user before.
        jira.issues[0].comments = vec![edited("5", 9, 2), edited("6", 8, 1)];
        jira.issues[1].comments = vec![edited("7", 60 * 24 * 20, 1)];
    });
    next_round(&mut syncer).await;
    let mut alerts: Vec<_> = syncer.take_alerts();
    alerts.sort_by(|a, b| a.issue_id.cmp(&b.issue_id));
    let alerts: Vec<_> = alerts.iter().map(|alert| alert.event.id.as_str()).collect();
    assert_eq!(alerts, ["edited:5", "edited:7"]);

    next_round(&mut syncer).await;
    assert!(syncer.take_alerts().is_empty());
}

fn edited(id: &str, created: i64, minutes: i64) -> Value {
    let mut comment = comment(id, SAM, created, mention());
    comment["updated"] = minutes_ago(minutes).to_string().into();
    comment
}

#[tokio::test]
async fn finds_a_mention_that_an_edit_has_added_to_an_old_comment() {
    let old = |id: u64| {
        let number = |n: u64| (id * 100 + n).to_string();
        let comments = (0..25).map(|n| comment(&number(n), SAM, 60 * 24 * 20, text("Tea")));
        comments.collect::<Vec<_>>()
    };
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![
            FakeIssue {
                comments: old(1),
                ..someone_elses(1)
            },
            FakeIssue {
                comments: old(2),
                ..mine(2)
            },
        ],
        ..Default::default()
    })
    .await;

    setup.change(|jira| {
        for issue in &mut jira.issues {
            issue.changed = true;
            issue.version += 1;
        }
        jira.issues[0].comments[2] = edited("102", 60 * 24 * 20, 1);
        jira.failing = Some(("changelog/bulkfetch", 500));
    });
    next_round(&mut syncer).await;
    assert!(inbox(&setup).is_empty());

    // A failure in between must not hide it.
    setup.jira().failing = None;
    next_round(&mut syncer).await;
    assert_eq!(only(&setup), [event("edited:102", true)]);
    let alerts = syncer.take_alerts();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].event.id, "edited:102");

    // Nobody has mentioned the user in the other one, and the first one is known now.
    let loaded = setup.requests_to("/rest/api/3/issue/1/comment").await;
    next_round(&mut syncer).await;
    assert_eq!(
        setup.requests_to("/rest/api/3/issue/1/comment").await,
        loaded
    );
    assert_eq!(setup.requests_to("/rest/api/3/issue/2/comment").await, 0);
}

#[tokio::test]
async fn notices_a_mention_that_an_edit_has_added_after_the_answer() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1), mine(2)],
        ..Default::default()
    })
    .await;
    setup.change(|jira| {
        for issue in &mut jira.issues {
            issue.changed = true;
        }
        jira.issues[0].comments = vec![edited("5", 4, 2), comment("6", ME, 3, text("Done"))];
        // The answer already knows this edit.
        jira.issues[1].comments = vec![edited("7", 4, 3), comment("8", ME, 2, text("Done"))];
    });
    for _ in 0..2 {
        next_round(&mut syncer).await;
    }

    let mut events: Vec<_> = inbox(&setup)
        .into_iter()
        .flat_map(|item| item.events)
        .map(|event| (event.id, event.is_read))
        .collect();
    events.sort();
    let expected = [
        ("comment:5", true),
        ("comment:7", true),
        ("edited:5", false),
    ];
    assert_eq!(events, expected.map(|(id, is_read)| (id.into(), is_read)));
    let alerts = syncer.take_alerts();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].event.id, "edited:5");
}

#[tokio::test]
async fn catches_up_after_the_clock_was_ahead() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1), mine(2)],
        ..Default::default()
    })
    .await;
    setup.change(|jira| {
        for issue in &mut jira.issues {
            issue.changed = true;
        }
        jira.issues[0].comments = vec![
            comment("5", SAM, 60 * 24 * 8, mention()),
            comment("6", SAM, 60 * 24 * 2, mention()),
        ];
        // Fettle reads these older comments already while the clock is wrong.
        jira.issues[1].comments = (100..125)
            .map(|id| comment(&id.to_string(), SAM, 60 * 24 * 20, text("Tea")))
            .collect();
        jira.issues[1].comments[2] = edited("102", 60 * 24 * 20, 60 * 24 * 2);
    });
    next_round(&mut syncer).await;
    let ahead = json!(Timestamp::now() + SignedDuration::from_hours(48)).to_string();
    let sql = "UPDATE settings SET value = ?1 WHERE name = 'inbox'";
    assert_eq!(setup.connection().execute(sql, [ahead]).unwrap(), 1);

    next_round(&mut syncer).await;
    let mut alerts: Vec<_> = syncer.take_alerts();
    alerts.sort_by(|a, b| a.issue_id.cmp(&b.issue_id));
    let alerts: Vec<_> = alerts.iter().map(|alert| alert.event.id.as_str()).collect();
    assert_eq!(alerts, ["comment:6", "edited:102"]);
    let events = inbox(&setup).into_iter().flat_map(|item| item.events);
    assert_eq!(events.count(), 2);
}

/// Two issues of the user with an unread comment each.
async fn two_unread() -> (Setup, Syncer) {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1), mine(2)],
        ..Default::default()
    })
    .await;
    setup.change(|jira| {
        for issue in &mut jira.issues {
            issue.changed = true;
            issue.comments = vec![comment(&issue.id.to_string(), SAM, 1, mention())];
        }
    });
    next_round(&mut syncer).await;
    assert_eq!(setup.store().unread_issues().unwrap(), 2);
    (setup, syncer)
}

#[tokio::test]
async fn an_issue_that_is_gone_leaves_the_inbox_but_not_what_is_unsent() {
    let (setup, mut syncer) = two_unread().await;
    let draft = Draft {
        text: "Unfinished".into(),
        document: None,
        audience: None,
        status: None,
        before: None,
        base: None,
    };
    let store = setup.store();
    store
        .save_draft("2", DraftField::Comment, Some(&draft))
        .unwrap();
    setup.change(|jira| {
        jira.issues.pop();
    });

    // Checking everything in every round would be too much.
    let checks = setup.requests_to("/rest/api/3/issue/bulkfetch").await;
    next_round(&mut syncer).await;
    assert_eq!(
        setup.requests_to("/rest/api/3/issue/bulkfetch").await,
        checks
    );

    // The search still finds it, even with something new and more comments than it sends.
    setup.change(|jira| {
        let mut outdated = mine(2);
        outdated.changed = true;
        outdated.comments = (100..125)
            .map(|id| comment(&id.to_string(), SAM, 60 * 24 * 20, text("Tea")))
            .chain([comment("3", SAM, 1, mention())])
            .collect();
        jira.outdated = Some(vec![outdated]);
    });
    let mut syncer = setup.syncer();
    for _ in 0..2 {
        next_round(&mut syncer).await;
        assert!(syncer.take_alerts().is_empty());
        assert_eq!(only(&setup), [event("comment:1", true)]);
    }
    assert_eq!(setup.store().unread_issues().unwrap(), 1);
    let kept = setup.store().draft("2", DraftField::Comment).unwrap();
    assert_eq!(kept, Some(draft));
}

#[tokio::test]
async fn an_incomplete_answer_removes_nothing_from_the_inbox() {
    let (setup, _) = two_unread().await;

    // Jira leaves out one of them, which still exists.
    setup.change(|jira| jira.missing_details = Some(2));
    next_round(&mut setup.syncer()).await;
    assert_eq!(setup.store().unread_issues().unwrap(), 2);

    // Neither does it say anything when asked for this one.
    setup.change(|jira| jira.failing = Some(("issue/2", 500)));
    next_round(&mut setup.syncer()).await;
    assert_eq!(setup.store().unread_issues().unwrap(), 2);
    assert_eq!(state(&setup, &ListId::Inbox).error, None);

    // It also hides everything from a token that has just become invalid.
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    setup.change(|jira| jira.is_logged_out = true);
    let error = loop {
        match syncer.load_next(&[]).await {
            Ok(is_loading) => assert!(is_loading),
            Err(error) => break error,
        }
    };
    assert!(matches!(error, SyncError::Jira(JiraError::LoginRejected)));
    assert_eq!(setup.store().unread_issues().unwrap(), 2);
}

#[tokio::test]
async fn leaves_out_news_from_a_newer_version_and_keeps_them() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1), mine(2)],
        ..Default::default()
    })
    .await;
    setup.change(|jira| {
        for issue in &mut jira.issues {
            issue.changed = true;
        }
        jira.issues[0].comments = vec![
            comment("5", SAM, 9, text("Look")),
            comment("6", SAM, 8, text("Here")),
        ];
        jira.issues[1].comments = vec![comment("7", SAM, 7, text("Look"))];
    });
    next_round(&mut syncer).await;
    assert_eq!(setup.store().unread_issues().unwrap(), 2);

    let set_kind = |kind: &str| {
        let sql = "UPDATE events SET event = json_set(event, '$.kind', ?1)
                   WHERE id IN ('comment:5', 'comment:7')";
        assert_eq!(setup.connection().execute(sql, [kind]).unwrap(), 2);
    };
    set_kind("fromTheFuture");
    assert_eq!(only(&setup), [event("comment:6", true)]);
    assert_eq!(setup.store().unread_issues().unwrap(), 1);

    // The sync looks at the unknown one to find out whether the mention is new.
    setup.change(|jira| {
        jira.issues[0].changed = true;
        let mut edited = comment("5", SAM, 9, mention());
        edited["updated"] = minutes_ago(1).to_string().into();
        jira.issues[0].comments[0] = edited;
    });
    next_round(&mut syncer).await;
    assert_eq!(
        only(&setup),
        [event("comment:6", true), event("edited:5", true)]
    );

    set_kind("comment");
    assert_eq!(inbox(&setup).len(), 2);
    assert_eq!(setup.store().unread_issues().unwrap(), 2);
}

#[tokio::test]
async fn a_project_that_is_gone_does_not_hide_the_others() {
    let (setup, mut syncer) = started(FakeJira::default()).await;
    for project in [PROJECT, 11] {
        let project = project.to_string();
        setup.store().choose_project(&project, true).unwrap();
    }

    setup.change(|jira| {
        jira.gone_project = Some(11);
        jira.issues = vec![FakeIssue {
            changed: true,
            fields: json!({ "created": minutes_ago(1).to_string() }),
            ..someone_elses(1)
        }];
    });
    next_round(&mut syncer).await;
    assert_eq!(only(&setup), [event("created:1", false)]);
}

#[tokio::test]
async fn a_new_issue_belongs_to_whoever_has_written_it() {
    let (setup, mut syncer) = started(FakeJira::default()).await;
    let new = |id: u64, creator: &str, history: Vec<Value>| FakeIssue {
        changed: true,
        fields: json!({
            "created": minutes_ago(3).to_string(),
            "creator": { "accountId": creator, "displayName": creator },
            "reporter": { "accountId": SAM, "displayName": "Sam Potter" },
            "description": mention(),
        }),
        history,
        ..mine(id)
    };
    let described = json!([{
        "fieldId": "description", "from": null, "to": null,
        "fromString": "", "toString": "[~accountid:me] look",
    }]);
    setup.change(|jira| {
        jira.issues = vec![
            new(1, ME, Vec::new()),
            new(2, "alex", vec![change("5", SAM, 2, described)]),
        ];
    });
    next_round(&mut syncer).await;

    let inbox = inbox(&setup);
    assert_eq!(inbox.len(), 1);
    let events = &inbox[0].events;
    assert_eq!(events[0].author.as_ref().unwrap().name, "alex");
    assert_eq!(
        events[0].news,
        News::Created {
            assigns_user: true,
            mentions_user: false,
            user_as: None,
        }
    );
    assert_eq!(events[1].news, News::Mentioned);
}

#[tokio::test]
async fn remembers_what_is_read_also_after_another_account() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1), mine(2)],
        ..Default::default()
    })
    .await;
    setup.change(|jira| {
        for issue in &mut jira.issues {
            issue.changed = true;
            issue.comments = vec![comment(&format!("c{}", issue.id), SAM, 1, mention())];
        }
    });
    next_round(&mut syncer).await;

    assert!(
        setup
            .store()
            .mark_events_for("another site", &["comment:c1".into()], true)
            .is_err()
    );
    let changed = setup
        .store()
        .mark_events(&["comment:c1".into()], true)
        .unwrap();
    assert!(changed.lists.contains(&ListId::Inbox));
    let again = setup.store().mark_events(&["comment:c1".into()], true);
    assert!(again.unwrap().is_empty());

    setup.change(|jira| jira.user = Some(SAM));
    next_round(&mut setup.syncer()).await;
    assert!(inbox(&setup).iter().all(|item| item.events[0].is_read));

    // Jira cannot send one of the issues when the user returns, and later it is gone.
    setup.change(|jira| {
        jira.user = None;
        jira.issues[1].assignee = None;
        jira.breaks_at = Some(2);
    });
    let mut returned = setup.syncer();
    next_round(&mut returned).await;
    assert_eq!(only(&setup), [event("comment:c1", true)]);
    setup.change(|jira| jira.breaks_at = None);
    next_round(&mut returned).await;
    assert_eq!(inbox(&setup).len(), 2);
    setup.change(|jira| _ = jira.issues.remove(1));
    setup
        .connection()
        .execute("DELETE FROM issues WHERE id = '2'", [])
        .unwrap();
    next_round(&mut setup.syncer()).await;
    assert_eq!(only(&setup), [event("comment:c1", true)]);
    assert!(inbox(&setup)[0].events[0].is_read);
}

/// Someone created the issue while Fettle was not running, and Jira could not send it yet.
async fn with_unsent_issue() -> (Setup, Syncer) {
    let (setup, mut syncer) = started(FakeJira::default()).await;
    let project = PROJECT.to_string();
    setup.store().choose_project(&project, true).unwrap();
    load_all(&mut syncer, None).await;
    setup.change(|jira| {
        jira.issues.push(FakeIssue {
            fields: json!({ "created": minutes_ago(120).to_string() }),
            changed: true,
            ..someone_elses(1)
        });
        jira.breaks_at = Some(1);
    });
    next_round(&mut syncer).await;
    assert!(inbox(&setup).is_empty());
    (setup, syncer)
}

#[tokio::test]
async fn a_new_issue_that_jira_cannot_send_is_looked_for_again() {
    let (setup, _) = with_unsent_issue().await;

    // By now, a search for the latest issues does not find it any more.
    setup.change(|jira| jira.breaks_at = None);
    let mut restarted = setup.syncer();
    next_round(&mut restarted).await;
    assert_eq!(only(&setup), [event("created:1", false)]);
    setup.change(|_| {});
    next_round(&mut restarted).await;
    assert!(setup.jira().loaded.is_empty());
}

#[tokio::test]
async fn a_new_issue_that_jira_never_sends_does_not_hold_up_other_news() {
    let (setup, mut syncer) = with_unsent_issue().await;

    setup.change(|jira| {
        jira.fails_to_retry = true;
        jira.issues.push(FakeIssue {
            changed: true,
            comments: vec![comment("5", SAM, 1, text("Hello"))],
            ..mine(2)
        });
    });
    next_round(&mut syncer).await;
    assert_eq!(only(&setup), [event("comment:5", true)]);

    setup.change(|jira| jira.breaks_at = None);
    next_round(&mut syncer).await;
    assert_eq!(inbox(&setup).len(), 2);
}

#[tokio::test]
async fn new_issues_that_the_first_look_could_not_load_count_as_read() {
    let old = FakeIssue {
        fields: json!({ "created": minutes_ago(120).to_string() }),
        changed: true,
        ..someone_elses(2)
    };
    let changed = FakeIssue {
        changed: true,
        ..mine(1)
    };
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![changed, old],
        failing: Some(("changelog/bulkfetch", 500)),
        ..Default::default()
    })
    .await;
    assert!(state(&setup, &ListId::Inbox).synced.is_none());
    let project = PROJECT.to_string();
    setup.store().choose_project(&project, true).unwrap();

    setup.jira().failing = Some(("issue/bulkfetch", 503));
    next_round(&mut syncer).await;
    setup.jira().failing = None;
    next_round(&mut syncer).await;
    assert_eq!(only(&setup), [event("created:2", false)]);
    assert!(inbox(&setup)[0].events[0].is_read);
}

#[tokio::test]
async fn a_new_issue_that_jira_could_not_send_is_still_new_when_the_user_gets_it() {
    let (setup, mut syncer) = with_unsent_issue().await;

    setup.change(|jira| {
        jira.breaks_at = None;
        let issue = &mut jira.issues[0];
        issue.assignee = Some(ME.into());
        issue.history = vec![change("7", SAM, 1, json!([new_assignee(None, Some(ME))]))];
        issue.changed = true;
    });
    next_round(&mut syncer).await;
    let events = [event("created:1", false), event("change:7:0", true)];
    assert_eq!(only(&setup), events);
}

#[tokio::test]
async fn works_without_watching_and_reports_what_jira_cannot_answer() {
    let (setup, mut syncer) = started(FakeJira {
        issues: vec![mine(1)],
        has_no_watching: true,
        ..Default::default()
    })
    .await;
    assert_eq!(state(&setup, &ListId::Inbox).error, None);

    setup.change(|jira| {
        jira.issues[0].changed = true;
        jira.issues[0].comments = vec![comment("5", SAM, 1, text("Hello"))];
        jira.failing = Some(("changelog/bulkfetch", 500));
    });
    next_round(&mut syncer).await;
    assert!(state(&setup, &ListId::Inbox).error.is_some());
    assert!(inbox(&setup).is_empty());

    // Nothing is lost.
    setup.jira().failing = None;
    next_round(&mut syncer).await;
    assert_eq!(state(&setup, &ListId::Inbox).error, None);
    assert_eq!(only(&setup), [event("comment:5", true)]);
}

#[tokio::test]
async fn logging_out_removes_the_news() {
    let (setup, _) = started(FakeJira {
        issues: vec![FakeIssue {
            changed: true,
            comments: vec![comment("5", SAM, 1, text("Hello"))],
            ..mine(1)
        }],
        ..Default::default()
    })
    .await;
    assert_eq!(inbox(&setup).len(), 1);

    log_out(&mut setup.store(), &TestVault::default()).unwrap();
    let rows = setup
        .connection()
        .query_row("SELECT count(*) FROM events", [], |row| row.get(0));
    assert_eq!(rows, Ok(0));
}
