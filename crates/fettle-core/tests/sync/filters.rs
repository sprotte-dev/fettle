//! Filters that are saved in Jira, from a simulated one, and JQL queries.

use std::slice;

use fettle_core::{
    change::DraftField,
    jira::JiraError,
    list::{FilterChoice, ListId, ListState},
    sync::{SyncError, Syncer},
};
use jiff::{SignedDuration, Timestamp};
use serde_json::json;

use crate::{
    fake_jira::{FakeFilter, FakeJira, SAM, Setup, mine},
    lists::{ids, load_all, someone_elses, state},
    setup::draft,
    sync,
};

fn list(id: u64) -> ListId {
    ListId::Filter(id.to_string())
}

fn filter(id: u64, name: &'static str, jql: &'static str, issues: &[u64]) -> FakeFilter {
    FakeFilter {
        id,
        name,
        jql,
        is_favourite: false,
        issues: issues.to_vec(),
    }
}

/// The user has chosen the first filter, but it is not loaded yet.
async fn chosen(filters: Vec<FakeFilter>) -> (Setup, Syncer) {
    let setup = Setup::new(FakeJira {
        issues: vec![mine(1), someone_elses(2), someone_elses(3)],
        filters,
        ..Default::default()
    })
    .await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    choose(&setup, true);
    (setup, syncer)
}

fn choose(setup: &Setup, is_chosen: bool) {
    let filter = setup.jira().filters[0].clone();
    let changed = setup
        .store()
        .choose_filter(&filter.id.to_string(), filter.name, is_chosen)
        .unwrap();
    assert!(changed.projects);
}

fn known(setup: &Setup) -> Vec<(String, bool)> {
    let filters = setup.store().filters().unwrap().into_iter();
    filters
        .map(|filter| (filter.name, filter.is_chosen))
        .collect()
}

#[tokio::test]
async fn a_chosen_filter_loads_in_its_own_order_and_stays_up_to_date() {
    let jql = "project = DEMO ORDER BY due ASC";
    let (setup, mut syncer) = chosen(vec![filter(100, "Late", jql, &[3, 1, 2])]).await;

    let changed = load_all(&mut syncer, None).await;
    assert!(changed.lists.contains(&list(100)));
    assert_eq!(
        setup.jira().filter_searches,
        ["filter = 100 ORDER BY due ASC"]
    );
    assert_eq!(ids(&setup, &list(100)), ["3", "1", "2"]);
    let loaded = state(&setup, &list(100));
    assert!(loaded.synced.is_some() && !loaded.is_loading);

    setup.change(|jira| {
        jira.filters[0].name = "Later";
        jira.filters[0].issues = vec![2, 3];
        jira.issues[2].summary = "Order more tea";
        jira.issues[2].changed = true;
    });
    sync(&mut syncer).await;
    let changed = load_all(&mut syncer, Some(&list(100))).await;

    assert!(changed.projects && changed.issues.contains("3"));
    assert_eq!(known(&setup), [("Later".to_owned(), true)]);
    assert_eq!(ids(&setup, &list(100)), ["2", "3"]);
    assert_eq!(setup.jira().loaded, ["3"]);
}

#[tokio::test]
async fn an_issue_that_returns_to_a_filter_is_loaded_again() {
    let (setup, mut syncer) = chosen(vec![filter(100, "Late", "", &[2, 3])]).await;
    load_all(&mut syncer, None).await;
    let draft = draft();
    setup
        .store()
        .save_draft("2", DraftField::Comment, Some(&draft))
        .unwrap();
    setup.change(|jira| jira.filters[0].issues = vec![3]);
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&list(100))).await;
    assert_eq!(setup.saved_ids(), ["1", "2", "3"]);

    // Nobody changes the issue when the filter finds it again.
    setup.change(|jira| {
        jira.issues[1].summary = "Order more tea";
        jira.issues[1].version += 1;
        jira.filters[0].issues = vec![2, 3];
        jira.failing = Some(("issue/bulkfetch", 429));
    });
    sync(&mut syncer).await;
    let error = loop {
        match syncer.load_next(&[list(100)]).await {
            Ok(is_busy) => assert!(is_busy),
            Err(error) => break error,
        }
    };
    let is_limited = matches!(error, SyncError::Jira(JiraError::RateLimited { .. }));
    assert!(is_limited, "{error}");
    assert_eq!(ids(&setup, &list(100)), ["2", "3"]);

    // Quitting meanwhile does not make the old copy a current one.
    setup.change(|jira| jira.failing = None);
    let mut restarted = setup.syncer();
    sync(&mut restarted).await;
    load_all(&mut restarted, Some(&list(100))).await;
    assert_eq!(setup.details("2").issue.summary, "Order more tea");
    assert_eq!(setup.jira().loaded, ["2"]);

    setup.change(|_| {});
    sync(&mut restarted).await;
    load_all(&mut restarted, Some(&list(100))).await;
    assert!(setup.jira().loaded.is_empty());
}

#[tokio::test]
async fn a_filter_that_is_gone_says_so_and_keeps_its_issues() {
    let (setup, mut syncer) = chosen(vec![filter(100, "Late", "", &[1, 2])]).await;
    load_all(&mut syncer, None).await;

    let deleted = setup.jira().filters[0].clone();
    setup.change(|jira| jira.filters.clear());
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&list(100))).await;

    assert_eq!(
        state(&setup, &list(100)).error.unwrap(),
        "This filter was deleted, or it is not shared with you any more."
    );
    assert_eq!(ids(&setup, &list(100)), ["1", "2"]);

    setup.change(|jira| jira.filters.push(deleted));
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&list(100))).await;
    assert_eq!(state(&setup, &list(100)).error, None);
}

#[tokio::test]
async fn removing_a_filter_removes_what_only_it_needs() {
    let (setup, mut syncer) = chosen(vec![filter(100, "Late", "", &[1, 2])]).await;
    load_all(&mut syncer, None).await;
    assert_eq!(setup.saved_ids(), ["1", "2"]);

    choose(&setup, false);
    // Even if it is still on screen.
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&list(100))).await;

    assert_eq!(setup.saved_ids(), ["1"]);
    assert_eq!(state(&setup, &list(100)), ListState::default());
}

#[tokio::test]
async fn offers_favourites_and_finds_all_others() {
    let mut favourite = filter(101, "Tea", "", &[]);
    favourite.is_favourite = true;
    let others = [
        filter(100, "Late", "", &[]),
        filter(102, "Team tea", "", &[]),
    ];
    let filters = [&others[..], &[favourite]].concat();
    let (setup, mut syncer) = chosen(filters).await;
    assert_eq!(
        known(&setup),
        [("Late".to_owned(), true), ("Tea".to_owned(), false)]
    );

    let found = syncer.login().unwrap().find_filters("tea").await.unwrap();
    let found = setup.store().show_found_filters(found).unwrap();
    let choice = |id: &str, name: &str| FilterChoice {
        id: id.into(),
        name: name.into(),
        is_chosen: false,
    };
    assert_eq!(found, [choice("102", "Team tea"), choice("101", "Tea")]);

    // One that is no favourite any more leaves, a chosen one stays.
    setup.change(|jira| jira.filters.last_mut().unwrap().is_favourite = false);
    let mut restarted = setup.syncer();
    sync(&mut restarted).await;
    load_all(&mut restarted, None).await;
    assert_eq!(known(&setup), [("Late".to_owned(), true)]);

    // Another account has its own.
    setup.change(|jira| jira.user = Some(SAM));
    sync(&mut syncer).await;
    assert!(known(&setup).is_empty());
}

fn query(jql: &str) -> ListId {
    ListId::Query(jql.into())
}

/// Jira has one issue of the user and two others, and a filter that finds these two.
async fn with_others() -> (Setup, Syncer) {
    let setup = Setup::new(FakeJira {
        issues: vec![mine(1), someone_elses(2), someone_elses(3)],
        filters: vec![filter(100, "Others", "", &[3, 2])],
        unsearchable: Some("nonsense"),
        ..Default::default()
    })
    .await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    (setup, syncer)
}

#[tokio::test]
async fn a_query_on_the_screen_loads_in_its_own_order_and_keeps_its_issues_after_an_error() {
    let (setup, mut syncer) = with_others().await;
    let others = query("filter = 100 order by due ASC");

    load_all(&mut syncer, Some(&others)).await;
    assert_eq!(
        setup.jira().filter_searches,
        ["filter = 100 ORDER BY due ASC"]
    );
    assert_eq!(ids(&setup, &others), ["3", "2"]);

    // The next time, only what has changed is loaded.
    setup.change(|jira| jira.issues[1].changed = true);
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&others)).await;
    assert_eq!(setup.jira().loaded, ["2"]);
    let searches = setup.jira().filter_searches.clone();
    assert!(searches[1].starts_with("(filter = 100) AND updated >= -"));

    setup.change(|jira| jira.unsearchable = Some("filter"));
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&others)).await;
    let error = state(&setup, &others).error;
    assert_eq!(error.as_deref(), Some("The field is not searchable."));
    assert_eq!(ids(&setup, &others), ["3", "2"]);
}

#[tokio::test]
async fn says_in_the_words_of_jira_why_a_query_does_not_work() {
    let (setup, syncer) = with_others().await;
    let login = syncer.login().unwrap();

    login.check_query("filter = 100 ").await.unwrap();
    let error = login.check_query("nonsense = 1").await.unwrap_err();
    assert_eq!(error.to_string(), "The field is not searchable.");

    setup.change(|jira| jira.fails_to_search = true);
    let error = login.check_query("filter = 100 ").await.unwrap_err();
    assert!(error.to_string().contains("HTTP 503"), "{error}");
}

#[tokio::test]
async fn a_saved_query_stays_up_to_date_and_another_one_leaves_after_a_while() {
    let (setup, mut syncer) = with_others().await;
    let (saved, other) = (query("filter = 100"), query("filter = 100 ORDER BY key"));
    let view = json!({ "list": saved });
    let (view, _) = setup.store().save_view(None, "Others", &view).unwrap();

    // Nobody has to look at it. An empty one is only a place to begin.
    load_all(&mut syncer, Some(&query(" "))).await;
    assert_eq!(ids(&setup, &saved), ["3", "2"]);
    assert_eq!(state(&setup, &query(" ")), ListState::default());

    load_all(&mut syncer, Some(&other)).await;
    let clean_up = || choose(&setup, true);
    clean_up();
    assert_eq!(ids(&setup, &other), ["3", "2"]);

    let long_ago = ListState {
        synced: Some(Timestamp::now() - SignedDuration::from_hours(8 * 24)),
        touched: Some(Timestamp::now() - SignedDuration::from_hours(8 * 24)),
        ..Default::default()
    };
    let expire = |list| setup.store().save_list_state(list, &long_ago).unwrap();
    // Someone looks at it again. It stays all the time, also when Jira does not answer.
    expire(&other);
    setup.change(|jira| jira.unsearchable = Some("filter"));
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&other)).await;
    clean_up();
    assert_eq!(ids(&setup, &other), ["3", "2"]);
    setup.change(|jira| jira.unsearchable = None);
    expire(&other);
    sync(&mut syncer).await;
    while syncer.load_next(slice::from_ref(&other)).await.unwrap() {
        assert_eq!(ids(&setup, &other), ["3", "2"]);
    }
    assert!(state(&setup, &other).synced > long_ago.synced);

    expire(&saved);
    expire(&other);
    clean_up();
    assert_eq!(ids(&setup, &saved), ["3", "2"]);
    assert!(ids(&setup, &other).is_empty());

    // Each of them can have thousands of issues.
    let tried: Vec<_> = (0..11)
        .map(|index| query(&format!("text ~ {index}")))
        .collect();
    for (index, list) in (0..).zip(&tried) {
        let state = ListState {
            touched: Some(Timestamp::now() - SignedDuration::from_mins(20 - index)),
            ..Default::default()
        };
        setup.store().save_list_state(list, &state).unwrap();
        setup.store().save_list(list, &["2".into()]).unwrap();
    }
    assert!(ids(&setup, &tried[0]).is_empty());
    assert!(tried[1..].iter().all(|list| ids(&setup, list) == ["2"]));
    assert_eq!(ids(&setup, &saved), ["3", "2"]);

    // One that Fettle only loaded in the background leaves before those that the user has opened.
    let never = ListState::default();
    setup.store().save_list_state(&saved, &never).unwrap();
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert!(state(&setup, &saved).synced.is_some());
    let changed = setup.store().delete_view(view).unwrap();
    assert_eq!(changed.lists, [saved].into());
}
