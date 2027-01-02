//! Logging in and out with a simulated Jira. The login goes into a variable, never into the
//! Keychain.

use fettle_core::{
    change::{Draft, DraftField, Edit},
    credentials::CredentialsError,
    list::ListId,
    logins::Place,
    store::{Owner, Store, StoreError},
    sync::{
        SyncError, Syncer,
        account::{CheckedLogin, LoginField, LoginProblem, check_site, log_out},
    },
};
use jiff::civil::date;
use serde_json::json;
use wiremock::{Mock, MockServer, ResponseTemplate, matchers::path};

use crate::{
    fake_jira::{ME, SAM, Setup, mine},
    sync,
    vault::{TestVault, logins},
};

async fn check(setup: &Setup) -> Result<CheckedLogin, LoginProblem> {
    let link = format!("{}/browse/DEMO-1", setup.site());
    let expires = Some(date(2027, 12, 1));
    CheckedLogin::check(&link, " demo@example.com ", "secret-token\n", expires).await
}

async fn problem(site: &str) -> LoginProblem {
    let result = CheckedLogin::check(site, "demo@example.com", "secret-token", None).await;
    result.err().expect("this login does not work")
}

fn account_of(setup: &Setup) -> Option<String> {
    let state = setup.store().sync_state().unwrap();
    state.map(|state| state.account)
}

pub(super) fn draft() -> Draft {
    Draft {
        text: "Not finished".into(),
        document: None,
        audience: None,
        status: None,
        base: None,
        before: None,
    }
}

#[tokio::test]
async fn a_working_login_is_saved_without_spaces_and_with_the_address_of_the_site() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    let logins = setup.logins();

    let login = check(&setup).await.unwrap();
    login.log_in(&mut setup.store(), &logins).unwrap();

    let saved = logins.load().unwrap().take(&Place::First).ok().unwrap();
    assert_eq!(saved.account, account_of(&setup));
    let saved = saved.credentials;
    assert_eq!(saved.site, setup.site());
    assert_eq!(saved.email, "demo@example.com");
    assert_eq!(saved.token, "secret-token");
    assert_eq!(saved.token_expires, Some(date(2027, 12, 1)));
    let state = setup.store().sync_state().unwrap().unwrap();
    assert_eq!(state.user.id, ME);
    assert_eq!(setup.store().last_sync().unwrap(), None);

    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    assert_eq!(setup.saved_ids(), ["1"]);
    assert!(setup.store().last_sync().unwrap().is_some());
}

#[tokio::test]
async fn says_what_is_wrong_with_a_login() {
    let setup = Setup::with_issues(Vec::new()).await;
    setup.change(|jira| jira.rejects_login = true);
    let rejected = check(&setup).await.err().unwrap();
    assert_eq!(rejected.field, Some(LoginField::Token));

    let empty_server = wiremock::MockServer::start().await;
    let missing = problem(&empty_server.uri()).await;
    assert_eq!(missing.field, Some(LoginField::Site));
    assert_eq!(missing.message, "There is no Jira site with this name.");

    let offline = problem("http://127.0.0.1:1").await;
    assert_eq!(offline.field, None);
    assert!(offline.message.contains("Could not reach Jira"));

    for site in ["https://example.com", "http://my-team.atlassian.net", ""] {
        assert_eq!(problem(site).await.field, Some(LoginField::Site), "{site}");
    }
}

#[tokio::test]
async fn finds_the_site_before_there_is_a_token() {
    let answers = async |answer: ResponseTemplate| {
        let server = MockServer::start().await;
        Mock::given(path("/rest/api/3/serverInfo"))
            .respond_with(answer)
            .mount(&server)
            .await;
        let link = server.uri().replace("://", "://me:secret@") + "/browse/DEMO-1";
        let result = check_site(&link).await;
        for request in server.received_requests().await.unwrap() {
            assert!(!request.headers.contains_key("authorization"));
        }
        result.map(|site| assert_eq!(site, server.uri()))
    };

    let info = json!({ "deploymentType": "Cloud" });
    let found = ResponseTemplate::new(200).set_body_json(info);
    answers(found).await.unwrap();
    // Some sites tell strangers nothing.
    for status in [401, 403] {
        answers(ResponseTemplate::new(status)).await.unwrap();
    }

    let missing = answers(ResponseTemplate::new(404)).await.unwrap_err();
    assert_eq!(missing.field, Some(LoginField::Site));
    let gone = json!({ "errorMessages": ["This site is not available."] });
    for status in [404, 410] {
        let answer = ResponseTemplate::new(status).set_body_json(&gone);
        answers(answer).await.unwrap_err();
    }
    let wifi = ResponseTemplate::new(200).set_body_string("<h1>Welcome</h1>");
    let other = answers(wifi).await.unwrap_err();
    assert!(other.message.contains("Something other than Jira"));
    let typo = check_site("https://example.com").await.unwrap_err();
    assert_eq!(typo.field, Some(LoginField::Site));
}

#[tokio::test]
async fn a_token_in_the_wrong_field_does_not_show_up_in_the_message() {
    let token = "ATATT3xFf_secret=12345678";
    assert!(!problem(token).await.message.contains("secret"));
}

#[tokio::test]
async fn switching_accounts_counts_each_change_once_while_sync_rejects_it() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    sync(&mut setup.syncer()).await;
    let mut store = setup.store();
    store
        .change("1", Edit::Summary("Order tea".into()))
        .unwrap();
    store.change("1", Edit::Comment("Please".into())).unwrap();
    setup.change(|jira| jira.user = Some(SAM));
    let second = check(&setup).await.unwrap();

    let writer = setup.connection();
    let rejecting = std::thread::spawn(move || {
        for _ in 0..100 {
            writer
                .execute(
                    r#"UPDATE changes SET rejection = CASE WHEN rejection IS NULL
                       THEN '{"reason":"No permission","isConflict":false}' END"#,
                    [],
                )
                .unwrap();
        }
    });
    for _ in 0..100 {
        let changes = store.changes().unwrap();
        assert_eq!(changes.waiting + changes.rejected.len(), 2);
        assert_eq!(second.changes_left_behind(&store).unwrap(), 2);
    }
    rejecting.join().unwrap();

    setup
        .connection()
        .execute("UPDATE changes SET edit = '{}', rejection = NULL", [])
        .unwrap();
    assert!(store.changes().is_err());
    assert!(second.changes_left_behind(&store).is_err());
}

#[tokio::test]
async fn another_account_finds_nothing_of_the_first_one_and_sends_nothing_for_it() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    let logins = setup.logins();
    let first = check(&setup).await.unwrap();
    assert_eq!(first.log_in(&mut setup.store(), &logins).unwrap(), None);
    sync(&mut setup.syncer()).await;
    let mut store = setup.store();
    let account = store.sync_state().unwrap().unwrap().account;
    let edit = Edit::Summary("Order more tea".into());
    store.change("1", edit).unwrap();
    store
        .save_draft("1", DraftField::Comment, Some(&draft()))
        .unwrap();
    let view = json!({ "list": { "kind": "mine" } });
    store.save_view(None, "Late", &view).unwrap();
    let dashboards = json!([{ "id": "1", "name": "Today", "columns": [] }]);
    store.save_dashboards(&account, &dashboards).unwrap();
    let order = json!([{ "name": "Done", "category": "done", "ids": ["3"] }]);
    store.save_status_order(&account, &order).unwrap();
    assert_eq!(first.changes_left_behind(&store).unwrap(), 0);

    setup.change(|jira| jira.user = Some(SAM));
    let second = check(&setup).await.unwrap();
    assert_eq!(second.changes_left_behind(&store).unwrap(), 1);
    let left = second.log_in(&mut store, &logins).unwrap();
    assert_eq!(left.as_ref(), Some(&account));

    // Before the first sync as well as after it.
    for _ in 0..2 {
        assert!(store.list(&ListId::Mine).unwrap().issues.is_empty());
        assert_eq!(store.changes().unwrap().waiting, 0);
        assert!(store.views().unwrap().is_empty());
        assert_eq!(store.dashboards().unwrap(), None);
        assert_eq!(store.status_order().unwrap(), None);
        assert_eq!(store.draft("1", DraftField::Comment).unwrap(), None);
        sync(&mut setup.syncer()).await;
    }
    assert_eq!(setup.jira().issues[0].fields, json!({}));
    // The window can still be saving the last text of the first account.
    let late = Draft {
        text: "Finished".into(),
        ..draft()
    };
    store
        .save_draft_of(&account, "1", &DraftField::Comment, Some(&late))
        .unwrap();
    assert_eq!(store.draft("1", DraftField::Comment).unwrap(), None);

    setup.change(|jira| jira.user = None);
    first.log_in(&mut store, &logins).unwrap();
    assert_eq!(store.changes().unwrap().waiting, 1);
    assert_eq!(store.views().unwrap()[0].name, "Late");
    assert_eq!(store.dashboards().unwrap(), Some(dashboards));
    assert_eq!(store.status_order().unwrap(), Some(order));
    assert_eq!(store.draft("1", DraftField::Comment).unwrap(), Some(late));
    sync(&mut setup.syncer()).await;
    assert_eq!(
        setup.jira().issues[0].fields["summary"],
        json!("Order more tea")
    );
}

#[tokio::test]
async fn a_numbered_database_has_its_own_login_and_keeps_its_owner() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    let logins = setup.logins();
    let first = check(&setup).await.unwrap();
    first.log_in(&mut setup.store(), &logins).unwrap();
    setup.change(|jira| jira.user = Some(SAM));
    let second = check(&setup).await.unwrap();
    let mut owner = Owner::from(setup.store().sync_state().unwrap().unwrap());
    owner.account = owner.account.replacen(ME, SAM, 1);
    owner.user.id = SAM.into();
    let sams = logins.accounts().add(&owner).unwrap();
    let mut store = Store::open(&sams).unwrap();

    assert!(matches!(
        first.log_in(&mut store, &logins).err(),
        Some(SyncError::Store(StoreError::OtherAccount))
    ));
    assert_eq!(store.sync_state().unwrap(), None);
    assert_eq!(second.log_in(&mut store, &logins).unwrap(), None);
    assert!(matches!(
        second.log_in(&mut setup.store(), &logins).err(),
        Some(SyncError::Store(StoreError::OtherAccount))
    ));

    let mut saved = logins.load().unwrap();
    let first = saved.take(&Place::First).ok().unwrap();
    assert_eq!(first.account, account_of(&setup));
    let second = saved.take(&Place::Other(owner.account.clone()));
    assert_eq!(second.ok().unwrap().account, Some(owner.account));

    // Such as a login from the environment.
    setup.change(|jira| jira.user = None);
    let mut wrong = Syncer::new(&first.credentials, store).unwrap();
    assert!(matches!(
        wrong.sync().await,
        Err(SyncError::Store(StoreError::OtherAccount))
    ));
    assert!(wrong.login().is_none());

    // An older Fettle has saved the login and stopped before it switched the database.
    setup.change(|jira| jira.user = Some(SAM));
    let wrong = Syncer::from_saved(&setup.database(), &logins, None);
    let (_, mut wrong) = wrong.ok().unwrap();
    assert!(matches!(
        wrong.sync().await,
        Err(SyncError::Store(StoreError::OtherAccount))
    ));
    assert_eq!(account_of(&setup), first.account);
}

#[tokio::test]
async fn logging_in_again_keeps_the_saved_issues() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    sync(&mut setup.syncer()).await;
    let last_sync = setup.store().last_sync().unwrap();

    let login = check(&setup).await.unwrap();
    let left = login.log_in(&mut setup.store(), &setup.logins());

    assert_eq!(left.unwrap(), None);
    assert_eq!(setup.saved_ids(), ["1"]);
    assert_eq!(setup.store().last_sync().unwrap(), last_sync);
}

#[tokio::test]
async fn two_processes_can_start_with_the_same_login_and_an_empty_store() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    let mut desktop = setup.syncer();
    setup.syncer().sync().await.unwrap();
    desktop.sync().await.unwrap();
    assert_eq!(setup.saved_ids(), ["1"]);
}

#[tokio::test]
async fn a_running_sync_cannot_restore_an_account_changed_by_another_process() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    let logins = setup.logins();
    let mut before_first_sync = setup.syncer();
    let mut desktop = setup.syncer();
    sync(&mut desktop).await;
    let mut loading_lists = setup.syncer();
    sync(&mut loading_lists).await;
    let mut store = setup.store();
    store.change("1", Edit::Comment("Private".into())).unwrap();
    let mut starting = setup.syncer();

    setup.change(|jira| jira.user = Some(SAM));
    let second = check(&setup).await.unwrap();
    second.log_in(&mut store, &logins).unwrap();
    // The credentials the desktop still holds continue to work for the first user.
    setup.change(|jira| jira.user = None);
    let requests = setup.requests_to("/rest/api/3/myself").await;
    assert!(matches!(
        loading_lists.load_next(&[]).await,
        Err(SyncError::LoginChanged)
    ));
    assert!(loading_lists.login().is_none());
    for old in [&mut desktop, &mut starting] {
        assert!(matches!(old.sync().await, Err(SyncError::LoginChanged)));
        assert!(old.login().is_none());
    }
    assert_eq!(setup.requests_to("/rest/api/3/myself").await, requests);
    assert!(matches!(
        before_first_sync.sync().await,
        Err(SyncError::LoginChanged)
    ));
    assert_eq!(store.sync_state().unwrap().unwrap().user.id, SAM);
    assert!(setup.jira().issues[0].comments.is_empty());
    assert!(setup.saved_ids().is_empty());

    setup.change(|jira| jira.user = Some(SAM));
    sync(&mut setup.syncer()).await;
    assert!(store.last_sync().unwrap().is_some());
    assert_eq!(desktop.last_sync().unwrap(), None);
}

#[tokio::test]
async fn logging_out_clears_what_came_from_jira_and_keeps_what_the_user_made() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    let logins = setup.logins();
    let login = check(&setup).await.unwrap();
    login.log_in(&mut setup.store(), &logins).unwrap();
    let mut desktop = setup.syncer();
    sync(&mut desktop).await;
    let edit = Edit::Comment("Later".into());
    setup.store().change("1", edit).unwrap();
    let account = setup.store().sync_state().unwrap().unwrap().account;

    let left = log_out(&mut setup.store(), &logins).unwrap();
    assert_eq!(left, Some(account));
    assert!(matches!(desktop.sync().await, Err(SyncError::LoginChanged)));
    assert!(desktop.login().is_none());
    assert!(setup.jira().issues[0].comments.is_empty());
    assert!(matches!(
        logins.load().unwrap().take(&Place::First).err(),
        Some(CredentialsError::NotLoggedIn)
    ));
    assert_eq!(setup.store().sync_state().unwrap(), None);
    assert!(setup.saved_ids().is_empty());

    login.log_in(&mut setup.store(), &logins).unwrap();
    sync(&mut setup.syncer()).await;
    assert_eq!(setup.jira().issues[0].comments.len(), 1);
}

#[tokio::test]
async fn a_login_that_cannot_be_saved_changes_nothing() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    sync(&mut setup.syncer()).await;
    setup.change(|jira| jira.user = Some(SAM));
    let login = check(&setup).await.unwrap();
    let vault = TestVault {
        room: Some(10),
        ..Default::default()
    };
    let logins = logins(setup.folder(), &vault);

    assert!(login.log_in(&mut setup.store(), &logins).is_err());

    assert_eq!(setup.saved_ids(), ["1"]);
}
