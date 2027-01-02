//! Runs the real program against a simulated Jira server and a temporary home folder.

use std::{
    fs,
    path::PathBuf,
    process::{Command, Output, Stdio},
};

use serde_json::{Value, json};
use tempfile::TempDir;
use wiremock::{Mock, MockServer, ResponseTemplate, matchers::path};

/// Where the program looks for the folder with its data.
const HOME: &str = if cfg!(windows) {
    "LOCALAPPDATA"
} else {
    "HOME"
};

async fn simulated_jira(login_status: u16, search: Value) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(path("/rest/api/3/myself"))
        .respond_with(ResponseTemplate::new(login_status).set_body_json(demo_user()))
        .mount(&server)
        .await;
    Mock::given(path("/rest/api/3/search/jql"))
        .respond_with(ResponseTemplate::new(200).set_body_json(search))
        .mount(&server)
        .await;
    for nothing in ["/rest/api/3/field", "/rest/api/3/user/assignable/search"] {
        Mock::given(path(nothing))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([])))
            .mount(&server)
            .await;
    }
    server
}

fn demo_user() -> Value {
    json!({ "accountId": "demo", "displayName": "Demo Person" })
}

fn two_issues() -> Value {
    json!({ "issues": [
        { "id": "1", "key": "DEMO-1", "fields": {
            "summary": "Kettle does not whistle",
            "assignee": demo_user(),
            "status": { "id": "2", "name": "In Prüfung", "statusCategory": { "key": "indeterminate" } },
            "updated": "2026-12-02T10:00:00.000+0100",
        } },
        { "id": "12", "key": "DEMO-12", "fields": {
            "summary": "Order more tea",
            "assignee": demo_user(),
            "status": { "id": "1", "name": "To Do", "statusCategory": { "key": "new" } },
            "updated": "2026-12-01T10:00:00.000+0100",
        } },
    ] })
}

fn fettle(home: &TempDir, jira: &str, arguments: &[&str]) -> Output {
    command(home, jira, arguments)
        .output()
        .expect("the program starts")
}

fn command(home: &TempDir, jira: &str, arguments: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_fettle-cli"));
    command
        .args(arguments)
        .env(HOME, home.path())
        // On Linux, they come before the home folder.
        .env_remove("XDG_DATA_HOME")
        .env_remove("XDG_CACHE_HOME")
        .env("FETTLE_SITE", jira)
        .env("FETTLE_EMAIL", "demo@example.com")
        .env("FETTLE_TOKEN", "demo-token");
    command
}

fn text(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap()
}

#[tokio::test]
async fn lists_and_searches_fetched_issues_after_jira_is_gone() {
    let home = TempDir::new().unwrap();
    let jira = simulated_jira(200, two_issues()).await;
    let site = jira.uri();

    let fetch = fettle(&home, &site, &["fetch"]);
    assert_eq!(text(fetch.stderr), "Issues saved: 2\n");
    drop(jira);

    let list = fettle(&home, &site, &["list"]);
    assert_eq!(
        text(list.stdout),
        "DEMO-1   In Prüfung  Kettle does not whistle\n\
         DEMO-12  To Do       Order more tea\n"
    );
    let search = fettle(&home, &site, &["search", "tea", "more"]);
    assert_eq!(text(search.stdout), "DEMO-12  To Do  Order more tea\n");
}

#[tokio::test]
async fn programs_that_start_at_the_same_time_make_one_list_of_accounts() {
    let home = TempDir::new().unwrap();
    let jira = simulated_jira(200, two_issues()).await;
    fettle(&home, &jira.uri(), &["fetch"]);
    let folder = data_folder(&home);
    let list = folder.join("accounts.json");
    let expected = fs::read_to_string(&list).unwrap();
    let account: Value = serde_json::from_str(&expected).unwrap();
    assert_eq!(account["accounts"][0]["database"], "fettle.db");
    assert_eq!(account["accounts"][0]["isLoggedIn"], true);
    assert!(!expected.contains("demo@example.com") && !expected.contains("demo-token"));

    for _ in 0..5 {
        fs::remove_file(&list).unwrap();
        let programs: Vec<_> = (0..6)
            .map(|_| {
                let mut list = command(&home, "unused", &["list"]);
                list.stdout(Stdio::piped()).spawn().unwrap()
            })
            .collect();
        for program in programs {
            let output = program.wait_with_output().unwrap();
            assert!(output.status.success());
            assert_eq!(text(output.stdout).lines().count(), 2);
        }
        assert_eq!(fs::read_to_string(&list).unwrap(), expected);
    }
    let databases = folder.read_dir().unwrap().filter(|file| {
        let path = file.as_ref().unwrap().path();
        path.extension().is_some_and(|ending| ending == "db")
    });
    assert_eq!(databases.count(), 1);
}

fn data_folder(home: &TempDir) -> PathBuf {
    let parent = if cfg!(windows) {
        ""
    } else if cfg!(target_os = "macos") {
        "Library/Application Support"
    } else {
        ".local/share"
    };
    home.path().join(parent).join(fettle_core::app::ID)
}

#[cfg(target_os = "linux")]
#[test]
fn other_users_cannot_read_the_saved_issues() {
    use std::os::unix::fs::PermissionsExt;

    let home = TempDir::new().unwrap();
    fettle(&home, "https://example.atlassian.net", &["list"]);

    for folder in [".local/share", ".cache"] {
        let mut folders = home.path().join(folder).read_dir().unwrap();
        let folder = folders.next().unwrap().unwrap();
        let mode = folder.metadata().unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700, "{folder:?}");
    }
}

#[tokio::test]
async fn a_failed_fetch_keeps_the_saved_issues() {
    let home = TempDir::new().unwrap();
    let jira = simulated_jira(200, two_issues()).await;
    fettle(&home, &jira.uri(), &["fetch"]);
    let rejecting_jira = simulated_jira(401, json!({ "issues": [] })).await;

    let fetch = fettle(&home, &rejecting_jira.uri(), &["fetch"]);

    assert!(!fetch.status.success());
    assert_eq!(
        text(fetch.stderr),
        "Error: Jira rejected the login. Check your email and API token.\n"
    );
    let list = fettle(&home, &jira.uri(), &["list"]);
    assert_eq!(text(list.stdout).lines().count(), 2);
}

#[tokio::test]
async fn tells_an_empty_store_from_a_search_without_matches() {
    let home = TempDir::new().unwrap();
    let nothing_saved = "No issues saved. Run `fettle-cli fetch` to load them.\n";

    let list = fettle(&home, "unused", &["list"]);
    assert_eq!(text(list.stderr), nothing_saved);
    let search = fettle(&home, "unused", &["search", "tea"]);
    assert_eq!(text(search.stderr), nothing_saved);

    let jira = simulated_jira(200, two_issues()).await;
    fettle(&home, &jira.uri(), &["fetch"]);
    let search = fettle(&home, "unused", &["search", "coffee"]);
    assert_eq!(text(search.stderr), "No saved issue matches.\n");
}

#[test]
fn refuses_an_incomplete_login_from_the_environment() {
    let home = TempDir::new().unwrap();

    let fetch = Command::new(env!("CARGO_BIN_EXE_fettle-cli"))
        .arg("fetch")
        .env(HOME, home.path())
        // On Linux, they come before the home folder.
        .env_remove("XDG_DATA_HOME")
        .env_remove("XDG_CACHE_HOME")
        .env("FETTLE_SITE", "example.atlassian.net")
        .env_remove("FETTLE_EMAIL")
        .env_remove("FETTLE_TOKEN")
        .output()
        .expect("the program starts");

    assert!(!fetch.status.success());
    assert_eq!(
        text(fetch.stderr),
        "Error: Set FETTLE_SITE, FETTLE_EMAIL and FETTLE_TOKEN together, or none of them.\n"
    );
}
