//! Runs the real program against a simulated Jira server.

use std::process::{Command, Output};

use serde_json::{Value, json};
use wiremock::{Mock, MockServer, ResponseTemplate, matchers::path};

const TOKEN: &str = "demo-token";

async fn run_against_jira(login_status: u16, search: Value) -> Output {
    let server = MockServer::start().await;
    Mock::given(path("/rest/api/3/myself"))
        .respond_with(ResponseTemplate::new(login_status))
        .mount(&server)
        .await;
    Mock::given(path("/rest/api/3/search/jql"))
        .respond_with(ResponseTemplate::new(200).set_body_json(search))
        .mount(&server)
        .await;

    Command::new(env!("CARGO_BIN_EXE_fettle-cli"))
        .env("FETTLE_SITE", server.uri())
        .env("FETTLE_EMAIL", "demo@example.com")
        .env("FETTLE_TOKEN", TOKEN)
        .output()
        .expect("the program starts")
}

#[tokio::test]
async fn prints_key_status_and_summary_in_columns() {
    let output = run_against_jira(
        200,
        json!({ "issues": [
            { "key": "DEMO-1", "fields": { "summary": "Kettle does not whistle", "status": { "name": "In Prüfung" } } },
            { "key": "DEMO-12", "fields": { "summary": "Order more tea", "status": { "name": "To Do" } } },
        ] }),
    )
    .await;

    assert!(output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        "DEMO-1   In Prüfung  Kettle does not whistle\n\
         DEMO-12  To Do       Order more tea\n"
    );
}

#[tokio::test]
async fn says_when_there_are_no_issues() {
    let output = run_against_jira(200, json!({ "issues": [] })).await;

    assert!(output.status.success());
    assert!(output.stdout.is_empty());
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "No issues are assigned to you.\n"
    );
}

#[tokio::test]
async fn fails_with_a_clear_message_for_a_wrong_token() {
    let output = run_against_jira(401, json!({ "issues": [] })).await;

    assert!(!output.status.success());
    let message = String::from_utf8(output.stderr).unwrap();
    assert_eq!(
        message,
        "Error: Jira rejected the login. Check your email and API token.\n"
    );
}
