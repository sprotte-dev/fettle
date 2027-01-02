//! What the log says when everything goes wrong. It is a process of its own, because the log and the
//! hook for panics belong to the whole process.

use std::{fs, path::Path, thread, time::Duration};

use fettle_core::{
    credentials::Credentials,
    jira::{JiraClient, JiraError},
    log::{self, Place, System},
    store::Store,
    sync::{SyncError, Syncer},
};
use serde_json::json;
use wiremock::{Mock, MockServer, ResponseTemplate, matchers::path};

/// Stands for everything that must never be in the log.
const SECRET: &str = "Hush";

fn login(site: String) -> Credentials {
    Credentials {
        site,
        email: format!("{SECRET}@example.com"),
        token: format!("{SECRET}-token"),
        token_expires: None,
    }
}

/// Without the time and how long something took, which are different every time.
fn events(log: &str) -> Vec<String> {
    let event = |line: &str| {
        let (time, event) = line.split_once(' ').unwrap();
        assert!(time.parse::<jiff::Timestamp>().is_ok(), "{line}");
        let words = event.split(' ').collect::<Vec<_>>();
        let words = words.iter().enumerate().map(|(index, word)| {
            let is_duration = words
                .get(index + 1)
                .is_some_and(|unit| unit.starts_with("ms"));
            if is_duration {
                word.trim_start_matches('(').parse::<u64>().unwrap();
                "_"
            } else {
                word
            }
        });
        words.collect::<Vec<_>>().join(" ")
    };
    log.lines().map(event).collect()
}

async fn jira_that_quotes() -> MockServer {
    let server = MockServer::start().await;
    let refusal = json!({
        "errorMessages": [format!("{SECRET} is not a valid summary.")],
        "errors": { SECRET: format!("The user {SECRET} does not exist.") },
    });
    for (what, answer) in [
        (
            "/rest/api/3/issue/HUSH-1",
            ResponseTemplate::new(400).set_body_json(refusal),
        ),
        (
            "/rest/api/3/issue/HUSH-2",
            ResponseTemplate::new(200).set_body_json(json!({ "id": { SECRET: SECRET } })),
        ),
        (
            "/rest/api/3/user/viewissue/search",
            ResponseTemplate::new(500).set_body_string(SECRET),
        ),
        (
            "/rest/api/3/user/assignable/search",
            ResponseTemplate::new(429).insert_header("Retry-After", "30"),
        ),
        (
            "/rest/api/3/myself",
            ResponseTemplate::new(200).set_body_string(format!("<p>{SECRET}</p>")),
        ),
    ] {
        Mock::given(path(what))
            .respond_with(answer)
            .mount(&server)
            .await;
    }
    server
}

fn log_errors(folder: &Path) {
    // Neither a database nor a folder.
    let file = folder.join("Hush.db");
    fs::write(&file, SECRET.repeat(1000)).unwrap();
    log::failed("A query", &Store::open(&file).err().unwrap());
    let inside = Store::open(&file.join("fettle.db")).err().unwrap();
    assert!(inside.to_string().contains("could not be created"));
    log::failed("A query", &inside);

    let invalid = JiraClient::new(&login(format!("https://{SECRET}.example.com")));
    log::failed("A sync", &SyncError::from(invalid.err().unwrap()));
    let refused = JiraError::RequestFailed {
        status: 403,
        message: SECRET.into(),
    };
    log::failed("A sync", &SyncError::from(refused));

    let panicking = thread::spawn(|| panic!("{SECRET} is not a number"));
    assert!(panicking.join().is_err());

    let place = Place {
        file: "assets/index-1.js",
        line: 1,
        column: 20,
    };
    log::window_failed("The window", "TypeError", Some(310), &[place]);
}

#[tokio::test]
async fn nothing_that_people_wrote_gets_into_the_log() {
    let folder = tempfile::Builder::new().prefix(SECRET).tempdir().unwrap();
    let log = folder.path().join("fettle.log");
    log::note("Nobody has started the log yet");
    log::start(log.clone());
    log::started(&System {
        name: "macOS",
        version: [27, 2, 0],
    });

    let server = jira_that_quotes().await;
    let jira = JiraClient::new(&login(server.uri())).unwrap();
    jira.issue("HUSH-1").await.unwrap_err();
    jira.issue("HUSH-2").await.unwrap_err();
    jira.issue("HUSH-3").await.unwrap_err();
    jira.find_people("HUSH-1", SECRET).await.unwrap_err();
    jira.assignable_people("HUSH").await.unwrap_err();
    let store = Store::open(&folder.path().join("fettle.db")).unwrap();
    let mut syncer = Syncer::new(&login(server.uri()), store).unwrap();
    let failure = syncer.sync().await.err();
    log::ended("A sync", Duration::from_millis(34), failure.as_ref());
    // Nothing listens there.
    let offline = JiraClient::new(&login("http://127.0.0.1:1".into())).unwrap();
    offline.current_user().await.unwrap_err();
    log_errors(folder.path());
    log::ended("A sync", Duration::from_millis(12), None::<&SyncError>);

    let report = log::report(&log);
    assert!(!report.to_lowercase().contains(&SECRET.to_lowercase()));
    let refused = if cfg!(windows) {
        10061
    } else if cfg!(target_os = "macos") {
        61
    } else {
        111
    };
    let mut events = events(&report);
    // The system decides how it calls this.
    let no_folder = events.remove(12);
    assert!(
        no_folder.starts_with("! A query failed: file or system, "),
        "{no_folder}"
    );
    let panic = events.remove(14);
    assert!(
        panic.starts_with("! Panic at crates/fettle-core/tests/log.rs:"),
        "{panic}"
    );
    assert_eq!(
        events,
        [
            &format!(
                "  Fettle {} started on macOS 27.2.0, {}",
                env!("CARGO_PKG_VERSION"),
                std::env::consts::ARCH
            ),
            "! GET /rest/api/3/issue/* 400 _ ms)",
            "  GET /rest/api/3/issue/* 200 _ ms)",
            "! The answer of /rest/api/3/issue/* could not be read: unexpected data",
            "  GET /rest/api/3/issue/* 404 _ ms)",
            "! GET /rest/api/3/user/viewissue/search 500 _ ms)",
            "! GET /rest/api/3/user/assignable/search 429 _ ms)",
            "  GET /rest/api/3/myself 200 _ ms)",
            "! The answer of /rest/api/3/myself could not be read: no valid JSON",
            "! A sync failed after _ ms: no valid JSON",
            &format!(
                "  GET /rest/api/3/myself failed: no connection, ConnectionRefused, code {refused} _ ms)"
            ),
            "! A query failed: database, code 26",
            "! A sync failed: no Jira site",
            "! A sync failed: refused by Jira, code 403",
            "! The window failed: TypeError, React error 310, assets/index-1.js:1:20",
            "  A sync finished after _ ms",
        ]
    );
}
