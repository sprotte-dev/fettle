//! Calls commands that ask Jira, with a simulated one that only knows the user.

use std::path::{Path, PathBuf};

use fettle_core::{
    credentials::Credentials,
    fields::Field,
    issue::{Person, Project},
    list::ListId,
    store::{Store, SyncState, Update},
    sync::Syncer,
};
use serde_json::json;
use tauri::{
    App, Manager,
    test::{MockRuntime, mock_app},
};
use tempfile::TempDir;
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::any};

use super::{create, filters, lists};
use crate::{LocalStore, sync::Background};

const CONNECTING: &str = "Fettle is still connecting to Jira.";
const SWITCHING: &str = "Fettle is still switching to your other Jira account.";
const OTHER_ACCOUNT: &str = "This belongs to another Jira account.";

/// The same user on another site, which can use the same IDs.
const OTHER: &str = "me other.atlassian.net";

fn answer(request: &Request) -> ResponseTemplate {
    let path = request.url.path();
    let answer = match path.strip_prefix("/rest/api/3/").unwrap_or(path) {
        "myself" => json!({
            "accountId": "me", "displayName": "Me", "active": true, "accountType": "atlassian",
        }),
        "field" | "user/viewissue/search" => json!([]),
        _ => json!({
            "issues": [], "values": [], "issueTypes": [], "fields": [], "results": [], "total": 0,
            "isLast": true,
        }),
    };
    ResponseTemplate::new(200).set_body_json(answer)
}

/// Like another Fettle process.
fn switch_to(account: &str, database: &Path) {
    let state = SyncState {
        account: account.into(),
        site: "https://other.atlassian.net".into(),
        user: Person {
            id: "me".into(),
            name: "Me".into(),
            picture: None,
        },
        synced: Default::default(),
        fully_synced: Default::default(),
    };
    let update = Update {
        issues: Vec::new(),
        mine: Vec::new(),
        in_sprint: Vec::new(),
        state,
    };
    Store::open(database).unwrap().apply(&update).unwrap();
}

struct Setup {
    jira: MockServer,
    folder: TempDir,
    app: App<MockRuntime>,
    /// The one of the login.
    account: String,
}

impl Setup {
    async fn after_first_sync() -> Self {
        let jira = MockServer::start().await;
        Mock::given(any()).respond_with(answer).mount(&jira).await;
        let folder = tempfile::tempdir().unwrap();
        let credentials = Credentials {
            site: jira.uri(),
            email: "me@example.com".into(),
            token: "demo-token".into(),
            token_expires: None,
        };
        let store = Store::open(&folder.path().join("test.db")).unwrap();
        let mut syncer = Syncer::new(&credentials, store).unwrap();
        syncer.sync().await.unwrap();
        let login = syncer.login().unwrap();
        let account = login.account().to_owned();

        let app = mock_app();
        app.manage(Background::from(login));
        let setup = Self {
            jira,
            folder,
            app,
            account,
        };
        setup.app.manage(LocalStore::from(setup.store()));
        setup
    }

    fn database(&self) -> PathBuf {
        self.folder.path().join("test.db")
    }

    fn store(&self) -> Store {
        Store::open(&self.database()).unwrap()
    }

    async fn requests(&self) -> usize {
        self.jira.received_requests().await.unwrap().len()
    }

    /// What every command says to a window with this account, and how many requests went out.
    async fn ask(&self, account: &str) -> (Vec<Result<(), String>>, usize) {
        let before = self.requests().await;
        let app = &self.app;
        let (store, background) = (|| app.state(), || app.state());
        let account = || account.to_owned();
        let project = Project {
            id: "1".into(),
            key: "TEA".into(),
            name: "Tea".into(),
        };
        let field: Field = serde_json::from_value(json!({
            "id": "labels", "name": "Labels", "type": "labels",
        }))
        .unwrap();
        let (id, tea) = (|| "1".to_owned(), || "tea".to_owned());
        let answers = vec![
            create::load_create_types(store(), background(), account(), id())
                .await
                .map(drop),
            create::load_create_form(store(), background(), account(), id(), id())
                .await
                .map(drop),
            create::find_people_in_project(store(), background(), account(), project, tea())
                .await
                .map(drop),
            create::find_options_for_new(
                store(),
                background(),
                account(),
                id(),
                id(),
                field,
                tea(),
            )
            .await
            .map(drop),
            filters::find_filters(store(), background(), account(), tea())
                .await
                .map(drop),
            filters::check_query(store(), background(), account(), tea()).await,
            lists::find_in_jira(store(), background(), account(), tea(), None)
                .await
                .map(drop),
        ];
        (answers, self.requests().await - before)
    }
}

fn all_say(message: &str, answers: &[Result<(), String>]) {
    for answer in answers {
        assert_eq!(answer, &Err(message.to_owned()));
    }
}

#[tokio::test]
async fn a_login_only_works_for_the_window_with_its_account() {
    let setup = Setup::after_first_sync().await;
    let (answers, requests) = setup.ask(&setup.account).await;
    assert!(answers.iter().all(Result::is_ok), "{answers:?}");
    assert!(requests >= answers.len());

    // The window still shows the account from before the switch.
    let (answers, requests) = setup.ask(OTHER).await;
    all_say(OTHER_ACCOUNT, &answers);
    assert_eq!(requests, 0);

    // The window is ahead of the sync, which still has the old login.
    switch_to(OTHER, &setup.database());
    for account in [OTHER, &setup.account] {
        let (answers, requests) = setup.ask(account).await;
        all_say(SWITCHING, &answers);
        assert_eq!(requests, 0);
    }
}

#[tokio::test]
async fn nobody_with_one_login_hears_about_another_one() {
    let setup = Setup::after_first_sync().await;
    // The window has not heard yet how the first sync ended.
    let (answers, requests) = setup.ask("").await;
    all_say(CONNECTING, &answers);
    assert_eq!(requests, 0);

    // Before that sync, for a login from the environment and for one from the form, which has
    // already saved the account.
    for (database, account) in [("new.db", ""), ("test.db", &*setup.account)] {
        let app = mock_app();
        let store = Store::open(&setup.folder.path().join(database)).unwrap();
        app.manage(LocalStore::from(store));
        app.manage(Background::default());
        let (account, query) = (account.to_owned(), "tea".to_owned());
        let found = filters::find_filters(app.state(), app.state(), account, query).await;
        assert_eq!(found.unwrap_err(), CONNECTING);
    }
}

#[tokio::test]
async fn a_late_call_from_before_a_switch_hides_no_list() {
    let setup = Setup::after_first_sync().await;
    let show = |account: &str| {
        let (app, lists) = (&setup.app, vec![ListId::Mine]);
        lists::show_lists(app.state(), app.state(), account.to_owned(), lists);
    };
    let is_visible = |account| {
        let background = setup.app.state::<Background>();
        background.is_visible(account, &ListId::Mine)
    };
    show(&setup.account);
    assert!(is_visible(&setup.account));

    switch_to(OTHER, &setup.database());
    show(OTHER);
    show(&setup.account);
    assert!(is_visible(OTHER));
}

#[tokio::test]
async fn an_answer_that_comes_after_a_switch_is_not_saved() {
    let setup = Setup::after_first_sync().await;
    setup.jira.reset().await;
    let database = setup.database();
    let switching = move |request: &Request| {
        switch_to(OTHER, &database);
        answer(request)
    };
    Mock::given(any())
        .respond_with(switching)
        .mount(&setup.jira)
        .await;

    let app = &setup.app;
    let (account, id) = (setup.account.clone(), "1".to_owned());
    let types = create::load_create_types(app.state(), app.state(), account, id).await;
    assert_eq!(types.unwrap_err(), OTHER_ACCOUNT);
    assert_eq!(setup.requests().await, 1);
    assert_eq!(setup.store().create_types("1").unwrap(), None);

    // Nor are the filters that were found mixed with the chosen ones of the other account.
    switch_to(&setup.account, &setup.database());
    let (account, query) = (setup.account.clone(), "tea".to_owned());
    let found = filters::find_filters(app.state(), app.state(), account, query).await;
    assert_eq!(found.unwrap_err(), OTHER_ACCOUNT);
}
