use jiff::Timestamp;
use serde_json::{Value, json};
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{method, path, query_param, query_param_is_missing},
};

use super::{JiraClient, JiraError, edit::Sent};
use crate::{
    change::{Audience, NewComment, document},
    create::Attempt,
    credentials::Credentials,
};

fn client(site: String) -> JiraClient {
    JiraClient::new(&Credentials {
        site,
        email: "me@example.com".into(),
        token: "token".into(),
        token_expires: None,
    })
    .unwrap()
}

#[test]
fn keeps_only_the_latest_fifty_distinct_changes_across_clones() {
    let jira = client("demo".into());
    for id in 1..=50 {
        jira.note_change(&id.to_string());
    }
    jira.clone().note_change("1");
    jira.clone().note_change("51");

    let changed = jira.changed.lock().unwrap();
    let ids: Vec<_> = changed.iter().map(|(id, _)| id.as_str()).collect();
    let expected: Vec<_> = (3..=50).chain([1, 51]).map(|id| id.to_string()).collect();
    assert_eq!(ids, expected);
}

#[test]
fn reports_exact_upload_limits() {
    for (limit, expected) in [
        (750_000, "750 kB"),
        (1_500_001, "1500001 bytes"),
        (1, "1 byte"),
    ] {
        assert_eq!(
            JiraError::FileTooBig { limit }.to_string(),
            format!("This Jira site only accepts files of up to {expected}.")
        );
    }
}

#[tokio::test]
async fn a_request_timeout_does_not_hide_an_issue_or_filter() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(408))
        .mount(&server)
        .await;
    let jira = client(server.uri());
    assert!(matches!(
        jira.find_issue("1").await,
        Err(JiraError::TimedOut(_))
    ));
    assert!(matches!(
        jira.filter("1").await,
        Err(JiraError::TimedOut(_))
    ));
}

#[tokio::test]
async fn finds_a_created_issue_on_a_later_page() {
    let server = MockServer::start().await;
    let search = || {
        Mock::given(path("/rest/api/3/search/jql"))
            .and(query_param("properties", "dev.sprotte.fettle"))
    };
    search()
        .and(query_param_is_missing("nextPageToken"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "issues": [{"id": "1"}], "nextPageToken": "more+2/=="
        })))
        .expect(1)
        .mount(&server)
        .await;
    search()
        .and(query_param("nextPageToken", "more+2/=="))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "issues": [{"id": "2", "properties": {"dev.sprotte.fettle": {"id": "mark"}}}]
        })))
        .expect(1)
        .mount(&server)
        .await;
    let attempt = Attempt {
        mark: "mark".into(),
        project_id: "10".into(),
        started: Timestamp::now(),
        issue_id: None,
    };
    let found = client(server.uri()).find_created(&attempt).await.unwrap();
    assert_eq!(found.as_deref(), Some("2"));
}

fn internal(id: &str) -> Value {
    json!({
        "id": id, "created": "2026-01-01T00:00:00Z",
        "author": {"accountId": "me", "displayName": "Me"},
        "jsdPublic": false, "body": document("Tea\n\n(Fettle mark)"), "properties": []
    })
}

async fn comments(server: &MockServer, start: usize, total: usize, page: Vec<Value>) {
    Mock::given(path("/rest/api/3/issue/1/comment"))
        .and(query_param("orderBy", "-created"))
        .and(query_param("expand", "properties"))
        .and(query_param("startAt", start.to_string()))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "total": total, "comments": page
        })))
        .expect(1)
        .mount(server)
        .await;
}

#[tokio::test]
async fn an_older_property_wins_over_a_newer_copy_of_the_text() {
    let server = MockServer::start().await;
    comments(&server, 0, 2, vec![internal("copy")]).await;
    let mut original = internal("original");
    original["body"] = document("Tea");
    original["properties"] = json!([{"key": "dev.sprotte.fettle", "value": {"id": "mark"}}]);
    comments(&server, 1, 2, vec![original]).await;

    let found = client(server.uri())
        .find_comment("1", "mark", "me", &"Tea".into(), Timestamp::UNIX_EPOCH)
        .await
        .unwrap();
    assert!(matches!(found, Some(Sent::Complete(comment)) if comment.id == "original"));
}

#[tokio::test]
async fn recovers_only_the_authors_own_internal_text_without_quotes() {
    let server = MockServer::start().await;
    let mut other = internal("other");
    other["author"]["accountId"] = json!("someone else");
    let mut public = internal("public");
    public["jsdPublic"] = json!(true);
    let mut quote = internal("quote");
    quote["body"]["content"] = json!([{
        "type": "blockquote", "content": quote["body"]["content"]
    }]);
    let mut extra = internal("extra");
    extra["body"] = document("Tea\n\n(Fettle mark)\n\nThanks");
    let mut copy = internal("copy");
    copy["properties"] = json!([{"key": "dev.sprotte.fettle", "value": {"id": "different"}}]);
    let mut page = vec![other, public, quote, extra, copy];
    comments(&server, 0, 6, page.clone()).await;
    page.remove(0);
    page.push(internal("original"));
    comments(&server, 1, 6, page).await;
    let sent = NewComment {
        audience: Some(Audience::Team),
        .."Tea".into()
    };
    let found = client(server.uri())
        .find_comment("1", "mark", "me", &sent, Timestamp::UNIX_EPOCH)
        .await
        .unwrap();
    assert!(matches!(found, Some(Sent::Unformatted(id)) if id == "original"));
}

#[tokio::test]
async fn a_customer_comment_cannot_trigger_formatting_of_an_internal_one() {
    let server = MockServer::start().await;
    comments(&server, 0, 1, vec![internal("copy")]).await;
    let sent = NewComment {
        audience: Some(Audience::Customers),
        .."Tea".into()
    };
    let found = client(server.uri())
        .find_comment("1", "mark", "me", &sent, Timestamp::UNIX_EPOCH)
        .await
        .unwrap();
    assert!(found.is_none());
}

#[tokio::test]
async fn an_unmarked_copy_of_a_reply_is_neither_formatted_nor_repeated() {
    let server = MockServer::start().await;
    let mut unmarked = internal("copy");
    unmarked["body"] = document("Tea");
    comments(&server, 0, 1, vec![unmarked]).await;
    let sent = NewComment {
        parent_id: Some("0".into()),
        .."Tea".into()
    };
    let found = client(server.uri())
        .find_comment("1", "mark", "me", &sent, Timestamp::UNIX_EPOCH)
        .await
        .unwrap();
    assert!(matches!(found, Some(Sent::Ambiguous)));
}

#[tokio::test]
async fn missing_properties_on_a_later_page_cannot_authorize_another_write() {
    let server = MockServer::start().await;
    comments(&server, 0, 2, vec![internal("copy")]).await;
    let mut incomplete = internal("original");
    incomplete.as_object_mut().unwrap().remove("properties");
    comments(&server, 1, 2, vec![incomplete]).await;
    let result = client(server.uri())
        .find_comment("1", "mark", "me", &"Tea".into(), Timestamp::UNIX_EPOCH)
        .await;
    assert!(matches!(result, Err(JiraError::UnexpectedResponse(_))));
}

#[tokio::test]
async fn uncertain_internal_comments_cannot_authorize_another_write() {
    let mut unknown_visibility = internal("1");
    unknown_visibility
        .as_object_mut()
        .unwrap()
        .remove("jsdPublic");
    let mut unknown_author = internal("2");
    unknown_author.as_object_mut().unwrap().remove("author");
    let mut normalized = internal("3");
    normalized["body"] = document("Tea\n(Fettle mark)");
    let mut malformed = internal("4");
    malformed["body"]["content"][0]["content"][0] =
        json!({"type": "unknown", "attrs": {"text": "Tea"}});
    let mut without_mark = internal("5");
    without_mark["body"] = document("Tea");
    for comment in [
        unknown_visibility,
        unknown_author,
        normalized,
        malformed,
        without_mark,
    ] {
        let server = MockServer::start().await;
        comments(&server, 0, 1, vec![comment]).await;
        let found = client(server.uri())
            .find_comment("1", "mark", "me", &"Tea".into(), Timestamp::UNIX_EPOCH)
            .await
            .unwrap();
        assert!(matches!(found, Some(Sent::Ambiguous)));
    }
}

#[tokio::test]
async fn an_older_comment_with_the_same_text_does_not_block_a_new_one() {
    let server = MockServer::start().await;
    let mut older = internal("1");
    older["body"] = document("Tea");
    comments(&server, 0, 1, vec![older]).await;
    let found = client(server.uri())
        .find_comment("1", "mark", "me", &"Tea".into(), Timestamp::now())
        .await
        .unwrap();
    assert!(found.is_none());
}

#[tokio::test]
async fn a_repeated_page_cannot_authorize_another_write() {
    let page: Vec<_> = (0..100)
        .map(|index| {
            let mut comment = internal(&index.to_string());
            comment["body"] = document("Reply");
            comment
        })
        .collect();
    // Jira can also count differently on the second page.
    for total in [101, 100] {
        let server = MockServer::start().await;
        comments(&server, 0, 101, page.clone()).await;
        comments(&server, 90, total, page.clone()).await;
        let result = client(server.uri())
            .find_comment("1", "mark", "me", &"Tea".into(), Timestamp::UNIX_EPOCH)
            .await;
        assert!(matches!(result, Err(JiraError::IncompleteResults)));
    }
}
