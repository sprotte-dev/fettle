//! Runs the Jira client against a simulated Jira server.

use std::{io::Read, net::TcpListener, time::Duration};

use fettle_core::{
    credentials::Credentials,
    fields::{Field, FieldType, FieldValue, FilledField},
    issue::{
        Attachment, Comment, Content, Fields, Issue, IssueDetails, Kind, Link, LinkedIssue, Parent,
        Person, Priority, Project, Status, StatusCategory, Transition,
    },
    jira::{JiraClient, JiraError},
};
use flate2::{Compression, read::GzEncoder};
use jiff::civil::date;
use serde_json::json;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{basic_auth, body_json, header, method, path, query_param, query_param_is_missing},
};

const EMAIL: &str = "demo@example.com";
const TOKEN: &str = "demo-token";
const MYSELF: &str = "/rest/api/3/myself";
const JQL: &str = "assignee = currentUser()";
const SEARCH: &str = "/rest/api/3/search/jql";

const FIRST_PAGE: &str = include_str!("fixtures/search_first_page.json");
const LAST_PAGE: &str = include_str!("fixtures/search_last_page.json");

fn credentials(site: &str) -> Credentials {
    Credentials {
        site: site.into(),
        email: EMAIL.into(),
        token: TOKEN.into(),
        token_expires: None,
    }
}

fn status(id: &str, name: &str, category: StatusCategory) -> Status {
    Status {
        id: id.into(),
        name: name.into(),
        category,
    }
}

fn client(site: &str) -> JiraClient {
    JiraClient::new(&credentials(site)).expect("the site is valid")
}

fn json_response(body: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_raw(body, "application/json")
}

async fn jira_answering(search: ResponseTemplate) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(path(SEARCH))
        .respond_with(search)
        .mount(&server)
        .await;
    server
}

fn linked(id: &str, key: &str) -> LinkedIssue {
    LinkedIssue {
        id: id.into(),
        key: key.into(),
        summary: "Another one".into(),
        status: status("1", "To Do", StatusCategory::ToDo),
    }
}

fn link(id: &str, relation: &str, issue_id: &str, key: &str) -> Link {
    Link {
        id: id.into(),
        relation: relation.into(),
        issue: linked(issue_id, key),
    }
}

async fn search_error(search: ResponseTemplate) -> JiraError {
    let server = jira_answering(search).await;
    load_error(&server.uri()).await
}

async fn load_error(site: &str) -> JiraError {
    client(site).issues(JQL).await.expect_err("loading fails")
}

#[tokio::test]
async fn sends_a_query_that_is_too_long_for_an_address_in_the_body() {
    let server = MockServer::start().await;
    let jql = format!("key IN ({})", ["TEA-1000"; 300].join(","));
    let page = |token: Option<&str>, answer| {
        let mut body = json!({
            "jql": jql, "fields": ["id"], "maxResults": 5000, "reconcileIssues": [],
        });
        if let Some(token) = token {
            body["nextPageToken"] = token.into();
        }
        Mock::given(method("POST"))
            .and(path(SEARCH))
            .and(body_json(body))
            .respond_with(ResponseTemplate::new(200).set_body_json(answer))
            .expect(1)
    };
    let first = json!({ "issues": [{ "id": "1" }], "nextPageToken": "next" });
    page(None, first).mount(&server).await;
    let last = json!({ "issues": [{ "id": "2" }], "isLast": true });
    page(Some("next"), last).mount(&server).await;

    let ids = client(&server.uri()).issue_ids(&jql).await.unwrap();
    assert_eq!(ids, ["1", "2"]);
}

#[tokio::test]
async fn loads_all_pages_of_a_search() {
    let server = MockServer::start().await;
    let search = || {
        Mock::given(method("GET"))
            .and(path(SEARCH))
            .and(basic_auth(EMAIL, TOKEN))
            .and(query_param("jql", JQL))
            .and(query_param("expand", "transitions,names,schema"))
            .and(query_param("fields", "*all,-worklog"))
    };
    search()
        .and(query_param_is_missing("nextPageToken"))
        .respond_with(json_response(FIRST_PAGE))
        .expect(1)
        .mount(&server)
        .await;
    search()
        .and(query_param("nextPageToken", "page+2/token=="))
        .respond_with(json_response(LAST_PAGE))
        .expect(1)
        .mount(&server)
        .await;
    // Only here, Jira says which comments are replies.
    let reply = json!({
        "id": "7", "parentId": 6, "created": "2026-12-27T08:00:00.000-0500", "body": {},
    });
    Mock::given(method("POST"))
        .and(path("/rest/api/3/comment/list"))
        .and(body_json(json!({ "ids": [7] })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "values": [reply] })))
        .expect(1)
        .mount(&server)
        .await;

    let issues = client(&server.uri()).issues(JQL).await.unwrap();

    assert_eq!(
        issues,
        [
            IssueDetails {
                issue: Issue {
                    id: "10001".into(),
                    key: "DEMO-1".into(),
                    summary: "Kettle does not whistle".into(),
                    status: status("3", "In Progress", StatusCategory::InProgress),
                    priority: Some(Priority {
                        id: "2".into(),
                        name: "High".into()
                    }),
                    assignee: Some(Person {
                        id: "demo".into(),
                        name: "Sam Potter".into(),
                        picture: None,
                    }),
                    updated: "2026-12-27T19:29:36.885Z".parse().unwrap(),
                    is_mine: false,
                    in_sprint: false,
                    is_flagged: false,
                    impediment: None,
                    fields: Fields {
                        kind: Some(Kind {
                            id: "10004".into(),
                            name: "Bug".into(),
                            is_subtask: false
                        }),
                        labels: vec!["kitchen".into()],
                        parent: Some(Parent {
                            id: "10009".into(),
                            key: "DEMO-9".into(),
                            summary: "Open the tea room".into()
                        }),
                        due: Some(date(2027, 1, 31)),
                        creator: None,
                        reporter: Some(Person {
                            id: "alex".into(),
                            name: "Alex Mug".into(),
                            picture: None,
                        }),
                        created: Some("2026-12-20T13:00:00Z".parse().unwrap()),
                        project: Some(Project {
                            id: "1".into(),
                            key: "DEMO".into(),
                            name: "Demo".into()
                        }),
                        has_customers: None,
                        watching: None,
                        is_locked: false,
                        others: Default::default(),
                    },
                    is_complete: true,
                },
                details_from: Some("2026-12-27T19:29:36.885Z".parse().unwrap()),
                description: Some(json!({ "type": "doc", "version": 1, "content": [] })),
                transitions: Some(vec![
                    Transition {
                        id: "31".into(),
                        to: status("5", "Done", StatusCategory::Done),
                        needs_input: false,
                        resolutions: Vec::new(),
                        fields: Vec::new(),
                        optional: Some(Vec::new()),
                        options: Default::default(),
                        has_unknown_form: false,
                    },
                    Transition {
                        id: "41".into(),
                        to: status("1", "To Do", StatusCategory::ToDo),
                        needs_input: false,
                        resolutions: Vec::new(),
                        fields: Vec::new(),
                        optional: Some(Vec::new()),
                        options: Default::default(),
                        has_unknown_form: true,
                    },
                ]),
                resolution: None,
                comments: vec![Comment {
                    id: "7".into(),
                    parent_id: Some("6".into()),
                    author: Some(Person {
                        id: "alex".into(),
                        name: "Alex Mug".into(),
                        picture: None,
                    }),
                    created: "2026-12-27T13:00:00Z".parse().unwrap(),
                    updated: None,
                    body: json!({
                        "type": "doc",
                        "version": 1,
                        "content": [{
                            "type": "paragraph",
                            "content": [{ "type": "text", "text": "Check the lid." }]
                        }]
                    }),
                    is_waiting: false,
                    is_internal: false,
                }],
                comment_count: 21,
                content: Some(Content {
                    web_links: None,
                    attachments: vec![Attachment {
                        id: "501".into(),
                        name: "kettle.png".into(),
                        size: 1234,
                        author: Some("Alex Mug".into()),
                        author_id: Some("alex".into()),
                        created: "2026-12-27T13:00:00Z".parse().unwrap(),
                        is_image: true,
                        media_id: None,
                    }],
                    links: vec![
                        link("61", "blocks", "10002", "DEMO-2"),
                        link("62", "is blocked by", "10003", "DEMO-3"),
                    ],
                    subtasks: vec![linked("10004", "DEMO-4")],
                    fields: Some(vec![FilledField {
                        field: Field {
                            id: "customfield_7".into(),
                            name: "Reviewer".into(),
                            kind: FieldType::Person,
                        },
                        value: FieldValue::People(vec![Person {
                            id: "sam".into(),
                            name: "Sam Potter".into(),
                            picture: None,
                        }]),
                    }]),
                    form: None,
                    rights: None,
                    deletable: None,
                }),
                tabs: None,
                own_comments: Default::default(),
            },
            IssueDetails {
                issue: Issue {
                    id: "10002".into(),
                    key: "DEMO-2".into(),
                    summary: "Order more tea".into(),
                    status: status("1", "To Do", StatusCategory::ToDo),
                    priority: None,
                    assignee: None,
                    updated: "2026-12-27T19:12:32.221Z".parse().unwrap(),
                    is_mine: false,
                    in_sprint: false,
                    is_flagged: false,
                    impediment: None,
                    fields: Fields::default(),
                    is_complete: true,
                },
                details_from: Some("2026-12-27T19:12:32.221Z".parse().unwrap()),
                description: None,
                transitions: Some(Vec::new()),
                resolution: None,
                comments: Vec::new(),
                comment_count: 0,
                content: Some(Content {
                    fields: Some(Vec::new()),
                    ..Default::default()
                }),
                tabs: None,
                own_comments: Default::default(),
            },
            IssueDetails {
                issue: Issue {
                    id: "10003".into(),
                    key: "DEMO-3".into(),
                    summary: "Descale the kettle".into(),
                    status: status("5", "Done", StatusCategory::Done),
                    priority: None,
                    assignee: None,
                    updated: "2026-07-01T07:00:00Z".parse().unwrap(),
                    is_mine: false,
                    in_sprint: false,
                    is_flagged: false,
                    impediment: None,
                    fields: Fields::default(),
                    is_complete: true,
                },
                details_from: Some("2026-07-01T07:00:00Z".parse().unwrap()),
                description: None,
                transitions: Some(Vec::new()),
                resolution: None,
                comments: Vec::new(),
                comment_count: 0,
                content: Some(Content {
                    fields: Some(Vec::new()),
                    ..Default::default()
                }),
                tabs: None,
                own_comments: Default::default(),
            },
        ]
    );
}

#[tokio::test]
async fn accepts_a_link_to_any_page_of_the_site() {
    let server = jira_answering(json_response(LAST_PAGE)).await;
    let link = format!("{}/jira/your-work?filter=1#top", server.uri());

    let issues = client(&link).issues(JQL).await.unwrap();

    assert_eq!(issues.len(), 1);
}

#[tokio::test]
async fn reports_a_wrong_token() {
    let server = MockServer::start().await;
    Mock::given(path(MYSELF))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;

    let error = client(&server.uri()).current_user().await.unwrap_err();

    assert!(matches!(error, JiraError::LoginRejected), "{error:?}");
}

#[tokio::test]
async fn rejects_a_login_page_that_answers_with_success() {
    let server = MockServer::start().await;
    Mock::given(path(MYSELF))
        .respond_with(ResponseTemplate::new(200).set_body_string("<html>Welcome</html>"))
        .mount(&server)
        .await;

    let result = client(&server.uri()).current_user().await;

    assert!(matches!(result, Err(JiraError::UnexpectedResponse(_))));
}

#[tokio::test]
async fn reports_an_incomplete_list_instead_of_accepting_it() {
    for page in [
        r#"{"issues": [], "isLast": false}"#,
        // The same page again and again.
        r#"{"issues": [], "isLast": false, "nextPageToken": "again"}"#,
    ] {
        let error = search_error(json_response(page)).await;
        assert!(matches!(error, JiraError::IncompleteResults), "{error:?}");
    }
}

#[tokio::test]
async fn reports_how_long_to_wait_when_rate_limited() {
    let error = search_error(ResponseTemplate::new(429).insert_header("Retry-After", "30")).await;

    assert!(
        matches!(error, JiraError::RateLimited { retry_after: Some(wait) } if wait == Duration::from_secs(30)),
        "{error:?}"
    );
    assert_eq!(
        error.to_string(),
        "Jira is limiting requests. Try again in 30 seconds."
    );
}

#[tokio::test]
async fn reports_rate_limiting_without_a_wait_time() {
    let error = search_error(ResponseTemplate::new(429)).await;

    assert_eq!(
        error.to_string(),
        "Jira is limiting requests. Try again in a moment."
    );
}

#[tokio::test]
async fn passes_on_the_reason_jira_gives() {
    let body = r#"{"errorMessages": ["The search is not valid."], "errors": {}}"#;
    let error = search_error(ResponseTemplate::new(400).set_body_string(body)).await;

    assert_eq!(
        error.to_string(),
        "Jira could not process the request (HTTP 400). The search is not valid."
    );
}

#[tokio::test]
async fn suggests_what_to_check_when_jira_gives_no_reason() {
    let body = r#"{"errorMessages": [], "errors": {}}"#;
    let error = search_error(ResponseTemplate::new(403).set_body_string(body)).await;

    assert_eq!(
        error.to_string(),
        "Jira could not process the request (HTTP 403). Check the site address and your Jira permissions."
    );
}

#[tokio::test]
async fn reports_an_outage_that_answers_with_html() {
    let error = search_error(ResponseTemplate::new(503).set_body_string("<html></html>")).await;

    assert_eq!(
        error.to_string(),
        "Jira could not process the request (HTTP 503). Try again in a moment."
    );
}

#[tokio::test]
async fn reports_a_response_that_is_not_json() {
    let error = search_error(json_response("<html>Not JSON</html>")).await;

    assert!(
        matches!(error, JiraError::UnexpectedResponse(_)),
        "{error:?}"
    );
}

#[tokio::test]
async fn reports_a_site_that_does_not_exist() {
    let server = MockServer::start().await;

    let error = load_error(&server.uri()).await;

    assert!(matches!(error, JiraError::SiteNotFound(_)), "{error:?}");
}

#[tokio::test]
async fn reports_a_missing_connection() {
    let unused_address = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();

    let error = load_error(&format!("http://{unused_address}")).await;

    assert!(matches!(error, JiraError::Unreachable { .. }), "{error:?}");
}

#[test]
fn rejects_sites_that_would_expose_the_token_or_make_no_sense() {
    for site in [
        "http://example.atlassian.net",
        "ftp://example.com",
        "https://example.com",
        "https://example.atlassian.net.example.org/browse/DEMO-1",
        "https://example.atlassian.net@example.org",
        "https://fakeatlassian.net",
        "",
        "not a site",
        // A token in the wrong field is longer than any name.
        &"a".repeat(64),
    ] {
        let result = JiraClient::new(&credentials(site));
        assert!(matches!(result, Err(JiraError::InvalidSite(_))), "{site:?}");
    }
}

#[test]
fn accepts_a_site_without_https_or_only_its_name() {
    for (site, address) in [
        ("example.atlassian.net", "https://example.atlassian.net"),
        (" my-team ", "https://my-team.atlassian.net"),
    ] {
        // The window reads this address, and an older login can have the site as it was typed.
        assert_eq!(client(site).site(), address);
    }
}

#[tokio::test]
async fn finds_colleagues_who_can_see_the_issue() {
    let server = MockServer::start().await;
    let user = |id: &str, name: &str, active: bool, kind: &str| {
        json!({
            "accountId": id,
            "displayName": name,
            "active": active,
            "accountType": kind
        })
    };
    Mock::given(path("/rest/api/3/user/viewissue/search"))
        .and(query_param("issueKey", "DEMO-1"))
        .and(query_param("query", "sa"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([
            user("sam", "Sam Potter", true, "atlassian"),
            user("former-colleague", "Sam Baker", false, "atlassian"),
            user("customer", "Sam Brewer", true, "customer"),
        ])))
        .mount(&server)
        .await;

    let people = client(&server.uri())
        .find_people("DEMO-1", "sa")
        .await
        .unwrap();

    assert_eq!(
        people,
        [Person {
            id: "sam".into(),
            name: "Sam Potter".into(),
            picture: None,
        }]
    );
}

#[tokio::test]
async fn reads_compressed_answers() {
    let compressed = |status, body: serde_json::Value| {
        let body = body.to_string();
        let mut bytes = Vec::new();
        GzEncoder::new(body.as_bytes(), Compression::default())
            .read_to_end(&mut bytes)
            .unwrap();
        ResponseTemplate::new(status)
            .set_body_raw(bytes, "application/json")
            .insert_header("content-encoding", "gzip")
    };
    let server = MockServer::start().await;
    Mock::given(path(MYSELF))
        .and(header("accept-encoding", "gzip"))
        .respond_with(compressed(
            200,
            json!({ "accountId": "sam", "displayName": "Sam Potter" }),
        ))
        .mount(&server)
        .await;
    Mock::given(path(SEARCH))
        .and(header("accept-encoding", "gzip"))
        .respond_with(compressed(
            400,
            json!({ "errorMessages": ["The filter is gone."] }),
        ))
        .mount(&server)
        .await;

    let user = client(&server.uri()).current_user().await.unwrap();
    assert_eq!(user.name, "Sam Potter");
    let error = load_error(&server.uri()).await;
    assert!(error.to_string().contains("The filter is gone."), "{error}");
}
