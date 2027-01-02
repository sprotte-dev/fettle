//! Files, links, comments and the history of an issue from a simulated Jira.

use std::{
    fs,
    io::Read,
    sync::{Arc, Mutex},
};

use fettle_core::{
    files::Size,
    issue::{Attachment, Content, Deletable, HistoryValue, WebLink},
    jira::{
        files::{DeletionError, TransferError},
        links::{NewWebLink, WebLinkError},
    },
    sync::{Syncer, lookup::Login},
};
use flate2::{Compression, read::GzEncoder};
use serde_json::{Value, json};
use tempfile::NamedTempFile;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{any, path},
};

use crate::{
    fake_jira::{
        FakeIssue, FakeJira, ME, Setup,
        files::{attachment, blocks},
        mine,
    },
    sync,
};

const KETTLE: &str = "00000000-0000-4000-8000-000000000001";
const STEAM: &str = "00000000-0000-4000-8000-000000000002";
const OTHER: &str = "00000000-0000-4000-8000-000000000003";
const MISSING: &str = "00000000-0000-4000-8000-000000000009";
const MEDIA: [(&str, &str); 3] = [("1", KETTLE), ("2", STEAM), ("3", OTHER)];

fn with_fields(id: u64, fields: Value) -> FakeIssue {
    FakeIssue { fields, ..mine(id) }
}

async fn logged_in(jira: FakeJira) -> (Setup, Syncer, Login) {
    let setup = Setup::new(jira).await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    let login = syncer.login().unwrap();
    (setup, syncer, login)
}

fn content(setup: &Setup) -> Content {
    setup.details("1").content.unwrap()
}

/// Two pictures with the same name and one with another.
async fn with_pictures(
    media: Vec<(&'static str, &'static str)>,
) -> (Setup, Login, Vec<Attachment>) {
    let attachments = json!([
        attachment("1", "steam.png"),
        attachment("2", "steam.png"),
        attachment("3", "kettle.png"),
    ]);
    let (setup, _, login) = logged_in(FakeJira {
        issues: vec![with_fields(1, json!({ "attachment": attachments }))],
        file_server: "https://files.example.com".into(),
        media,
        ..Default::default()
    })
    .await;
    let attachments = content(&setup).attachments;
    (setup, login, attachments)
}

#[tokio::test]
async fn finds_the_image_of_a_text_by_its_media_id() {
    let (_setup, login, attachments) = with_pictures(MEDIA.to_vec()).await;

    let found = login.find_media(&attachments, STEAM, Some("steam.png"));
    let found = found.await.unwrap();
    assert_eq!(found.attachment.unwrap().id, "2");
    assert_eq!(found.learned.len(), 2);

    // A renamed text of an image does not matter.
    let found = login.find_media(&attachments, OTHER, Some("steam.png"));
    assert_eq!(found.await.unwrap().attachment.unwrap().id, "3");
}

#[tokio::test]
async fn never_shows_an_image_that_only_has_the_right_name() {
    let (_setup, login, attachments) = with_pictures(MEDIA.to_vec()).await;

    let found = login.find_media(&attachments, MISSING, Some("kettle.png"));

    assert_eq!(found.await.unwrap().attachment, None);
}

#[tokio::test]
async fn a_unique_name_is_enough_when_jira_tells_no_media_ids() {
    let (_setup, login, attachments) =
        with_pictures(vec![("1", "a"), ("2", "b"), ("3", "c")]).await;

    let found = login.find_media(&attachments, KETTLE, Some("kettle.png"));
    assert_eq!(found.await.unwrap().attachment.unwrap().id, "3");
    let found = login.find_media(&attachments, STEAM, Some("steam.png"));
    assert_eq!(found.await.unwrap().attachment, None);
}

#[tokio::test]
async fn remembers_the_media_ids_it_has_learned_before_an_error() {
    let (setup, login, attachments) = with_pictures(MEDIA.to_vec()).await;

    setup.change(|jira| jira.failing = Some(("attachment/content/2", 503)));
    let found = login.find_media(&attachments, MISSING, Some("kettle.png"));
    let found = found.await.unwrap();
    assert_eq!(found.attachment, None);
    assert_eq!(found.learned.len(), 2);
    assert_eq!(found.learned["3"], OTHER);
    assert_eq!(found.learned["1"], KETTLE);

    setup.change(|jira| jira.failing = Some(("attachment/content/3", 503)));
    let found = login.find_media(&attachments, MISSING, Some("kettle.png"));
    assert!(found.await.is_err());
}

#[tokio::test]
async fn downloads_from_another_host_without_the_token() {
    let file_server = MockServer::start().await;
    Mock::given(any())
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"tea"))
        .mount(&file_server)
        .await;
    let (setup, _, login) = logged_in(FakeJira {
        issues: vec![with_fields(
            1,
            json!({ "attachment": [attachment("1", "a.png"), attachment("2", "b.png")] }),
        )],
        file_server: file_server.uri(),
        media: vec![("1", KETTLE)],
        ..Default::default()
    })
    .await;
    let attachments = content(&setup).attachments;
    let file = NamedTempFile::new().unwrap();

    for size in [Size::Full, Size::Small] {
        file.as_file().set_len(0).unwrap();
        let download = login.download(&attachments[0], size, file.path());
        download.await.unwrap();
        assert_eq!(fs::read(file.path()).unwrap(), b"tea");
    }

    let requests = file_server.received_requests().await.unwrap();
    let paths: Vec<_> = requests.iter().map(|request| request.url.path()).collect();
    let file_path = |what: &str| format!("/file/{KETTLE}/{what}");
    assert_eq!(paths, [file_path("content"), file_path("thumbnail")]);
    for request in requests {
        assert!(!request.headers.contains_key("authorization"));
    }

    let error = login.download(&attachments[1], Size::Full, file.path());
    let error = error.await.unwrap_err();
    assert!(error.to_string().contains("The attachment does not exist"));
}

/// Jira's file server compresses texts on the way, but not files that are archives themselves.
#[tokio::test]
async fn only_unpacks_what_was_compressed_for_the_transfer() {
    let text = "tea\n".repeat(1000).into_bytes();
    let mut archive = Vec::new();
    GzEncoder::new(&text[..], Compression::default())
        .read_to_end(&mut archive)
        .unwrap();
    let file_server = MockServer::start().await;
    let answer = |mime_type| ResponseTemplate::new(200).set_body_raw(archive.clone(), mime_type);
    Mock::given(path(format!("/file/{KETTLE}/content")))
        .respond_with(answer("text/plain").insert_header("content-encoding", "gzip"))
        .mount(&file_server)
        .await;
    Mock::given(path(format!("/file/{STEAM}/content")))
        .respond_with(answer("application/gzip"))
        .mount(&file_server)
        .await;
    let (setup, _, login) = logged_in(FakeJira {
        issues: vec![with_fields(
            1,
            json!({ "attachment": [attachment("1", "tea.txt"), attachment("2", "tea.txt.gz")] }),
        )],
        file_server: file_server.uri(),
        media: vec![("1", KETTLE), ("2", STEAM)],
        ..Default::default()
    })
    .await;

    for (attachment, expected) in content(&setup).attachments.iter().zip([&text, &archive]) {
        let file = NamedTempFile::new().unwrap();
        let download = login.download(attachment, Size::Full, file.path());
        download.await.unwrap();
        assert!(
            fs::read(file.path()).unwrap() == *expected,
            "{}",
            attachment.name
        );
    }
}

#[tokio::test]
async fn loads_the_picture_of_a_person_without_the_token() {
    let elsewhere = MockServer::start().await;
    Mock::given(path("/sam"))
        .respond_with(ResponseTemplate::new(302).insert_header("location", "/initials.png"))
        .mount(&elsewhere)
        .await;
    Mock::given(path("/initials.png"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"SP"))
        .mount(&elsewhere)
        .await;
    let (_setup, _, login) = logged_in(FakeJira::default()).await;
    let file = NamedTempFile::new().unwrap();

    let address = format!("{}/sam", elsewhere.uri());
    let download = login.download_picture(&address, file.path());
    download.await.unwrap();

    assert_eq!(fs::read(file.path()).unwrap(), b"SP");
    let requests = elsewhere.received_requests().await.unwrap();
    assert_eq!(requests.len(), 2);
    for request in requests {
        assert!(!request.headers.contains_key("authorization"));
    }
}

#[tokio::test]
async fn knows_the_pictures_of_everyone_in_the_issues() {
    let reporter = json!({
        "accountId": "reporter",
        "displayName": "Jo Green",
        "avatarUrls": { "48x48": "https://pictures.example/jo.png" }
    });
    let (setup, _, _) = logged_in(FakeJira {
        issues: vec![with_fields(1, json!({ "reporter": reporter }))],
        ..Default::default()
    })
    .await;

    let (_, address) = setup.store().picture(ME).unwrap().unwrap();
    assert_eq!(address, format!("https://pictures.example/{ME}"));
    let (_, address) = setup.store().picture("reporter").unwrap().unwrap();
    assert_eq!(address, "https://pictures.example/jo.png");
    assert_eq!(setup.store().picture("nobody").unwrap(), None);
}

async fn upload(login: &Login, data: impl AsRef<[u8]>) -> (Result<(), TransferError>, Vec<u64>) {
    let file = NamedTempFile::new().unwrap();
    fs::write(file.path(), data).unwrap();
    let progress = Arc::new(Mutex::new(Vec::new()));
    let seen = progress.clone();
    let result = login
        .attach("1", "Menü \"new\".txt", "text/plain", file.path(), {
            move |sent| seen.lock().unwrap().push(sent)
        })
        .await;
    let progress = progress.lock().unwrap().clone();
    (result, progress)
}

#[tokio::test]
async fn adds_a_file_and_says_how_far_it_is() {
    let (setup, _, login) = logged_in(FakeJira {
        issues: vec![mine(1)],
        upload_limit: 1_000_000,
        ..Default::default()
    })
    .await;

    let (result, progress) = upload(&login, b"\xff\r\n--tea".repeat(50_000)).await;

    result.unwrap();
    assert_eq!(progress, [0, 262_144, 400_000]);
    let loaded = login.issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    let [file] = &content(&setup).attachments[..] else {
        panic!("one file was added");
    };
    assert_eq!((file.size, file.is_image), (400_000, false));
    assert_eq!(file.name, "Menü \"new\".txt");
}

#[tokio::test]
async fn says_why_a_file_was_not_added_and_when_that_is_unclear() {
    let (setup, _, login) = logged_in(FakeJira {
        issues: vec![mine(1)],
        upload_limit: 2_000_000,
        ..Default::default()
    })
    .await;

    let (result, progress) = upload(&login, "a".repeat(2_000_001)).await;
    let error = result.unwrap_err().to_string();
    assert_eq!(error, "This Jira site only accepts files of up to 2 MB.");
    assert!(progress.is_empty());

    setup.change(|jira| jira.refusal = Some("No permission"));
    let (result, _) = upload(&login, "tea").await;
    assert!(matches!(result, Err(TransferError::Jira(_))));

    setup.change(|jira| {
        jira.refusal = None;
        jira.loses_responses = true;
    });
    let (result, _) = upload(&login, "tea").await;
    assert!(matches!(result, Err(TransferError::Unclear(_))));
}

async fn with_files() -> (Setup, Syncer, Login) {
    let files = json!([attachment("1", "a.png"), attachment("2", "b.png")]);
    logged_in(FakeJira {
        issues: vec![with_fields(1, json!({ "attachment": files }))],
        ..Default::default()
    })
    .await
}

#[tokio::test]
async fn deletes_a_file_and_knows_when_it_is_gone_without_an_answer() {
    let (setup, mut syncer, login) = with_files().await;
    let loaded = login.issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    assert_eq!(content(&setup).deletable, Some(Deletable::Own));
    assert_eq!(
        content(&setup).attachments[0].author_id.as_deref(),
        Some(ME)
    );
    // The search still finds the file for a while.
    setup.change(crate::stale_search);

    login.delete_attachment("1", "1").await.unwrap();
    sync(&mut syncer).await;
    let [left] = &content(&setup).attachments[..] else {
        panic!("one file is left");
    };
    assert_eq!(left.id, "2");
    // Someone else was faster.
    login.delete_attachment("1", "1").await.unwrap();

    setup.change(|jira| jira.loses_responses = true);
    login.delete_attachment("1", "2").await.unwrap();
    assert_eq!(setup.jira().issues[0].fields["attachment"], json!([]));
}

#[tokio::test]
async fn never_says_that_a_file_is_gone_when_that_is_not_certain() {
    let (setup, _, login) = with_files().await;

    setup.change(|jira| jira.refusal = Some("No permission"));
    let error = login.delete_attachment("1", "1").await.unwrap_err();
    assert!(matches!(error, DeletionError::Refused(_)));
    assert!(error.to_string().contains("No permission"));

    setup.change(|jira| {
        jira.refusal = None;
        jira.loses_responses = true;
        jira.failing = Some(("issue/1", 503));
    });
    let error = login.delete_attachment("1", "1").await.unwrap_err();
    assert!(matches!(error, DeletionError::Unclear(_)));

    // Jira answers a request for the file as if it did not exist, but it can still be there.
    setup.change(|jira| jira.failing = Some(("issue/1", 404)));
    let error = login.delete_attachment("1", "1").await.unwrap_err();
    assert!(matches!(error, DeletionError::IssueHidden(_)));
}

#[tokio::test]
async fn never_says_that_a_file_is_missing_without_the_list() {
    let (setup, _, login) = with_files().await;
    assert!(login.has_attachment_named("1", "a.png").await.unwrap());
    assert!(!login.has_attachment_named("1", "c.png").await.unwrap());

    setup.change(|jira| jira.issues[0].fields = json!({}));
    assert!(login.has_attachment_named("1", "a.png").await.is_err());
}

#[tokio::test]
async fn links_issues_in_the_right_direction() {
    let (setup, _, login) = logged_in(FakeJira {
        issues: vec![mine(1), mine(2)],
        ..Default::default()
    })
    .await;

    let types = login.link_types().await.unwrap();
    assert_eq!(types[0].outward, "blocks");
    login.add_link(&types[0].id, "1", "2").await.unwrap();

    // The page of the first issue shows the second one as its outward issue: "blocks".
    assert_eq!(
        setup.jira().new_links,
        [json!({
            "type": { "id": "1" },
            "inwardIssue": { "id": "1" },
            "outwardIssue": { "id": "2" },
        })]
    );
}

#[tokio::test]
async fn removes_a_link_and_notices_when_jira_does_not() {
    let links = json!({ "issuelinks": [blocks("61", 2), blocks("62", 2)] });
    let (setup, mut syncer, login) = logged_in(FakeJira {
        issues: vec![with_fields(1, links), mine(2)],
        ..Default::default()
    })
    .await;
    assert_eq!(content(&setup).links[0].relation, "blocks");
    // The search still finds the link for a while.
    setup.change(crate::stale_search);

    login.remove_link("1", "2", "61").await.unwrap();
    let loaded = login.issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    sync(&mut syncer).await;
    let links = content(&setup).links;
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].id, "62");
    // Someone else was faster.
    login.remove_link("1", "2", "61").await.unwrap();

    setup.change(|jira| jira.refusal = Some("No permission"));
    let error = login.remove_link("1", "2", "62").await.unwrap_err();
    assert!(error.to_string().contains("No permission"));
}

#[tokio::test]
async fn keeps_the_links_to_other_websites_until_they_are_loaded_again() {
    let page = json!({
        "id": 11, "globalId": "appId=1&pageId=2",
        "application": { "type": "com.atlassian.confluence", "name": "Confluence" },
        "relationship": "mentioned in",
        "object": {
            "url": "https://example.atlassian.net@wiki.example.com:8080/pages?pageId=2",
            "title": "Page", "icon": {}, "status": { "icon": {} },
        },
    });
    let plain = |id: u32, url: &str| {
        json!({
            "id": id, "application": {}, "object": { "url": url, "title": "Design", "icon": {} },
        })
    };
    let (setup, mut syncer, login) = logged_in(FakeJira {
        issues: vec![mine(1)],
        web_links: vec![
            page,
            plain(12, "javascript:alert(1)"),
            plain(9, "HTTPS://Example.com"),
        ],
        ..Default::default()
    })
    .await;
    assert_eq!(content(&setup).web_links, None);
    let load = async || {
        let links = login.web_links("1").await.unwrap();
        let mut store = setup.store();
        store.save_web_links(login.account(), "1", links).unwrap()
    };

    assert!(!load().await.is_empty());
    // Nothing has changed.
    assert!(load().await.is_empty());
    setup.change(|jira| jira.issues[0].changed = true);
    sync(&mut syncer).await;

    let design = WebLink {
        id: "9".into(),
        url: "https://example.com/".into(),
        host: "example.com".into(),
        title: "Design".into(),
        summary: None,
        relation: None,
        app: None,
    };
    let page = WebLink {
        id: "11".into(),
        url: "https://example.atlassian.net@wiki.example.com:8080/pages?pageId=2".into(),
        host: "wiki.example.com:8080".into(),
        title: "Page".into(),
        relation: Some("mentioned in".into()),
        app: Some("Confluence".into()),
        ..design.clone()
    };
    assert_eq!(content(&setup).web_links, Some(vec![design, page]));

    setup.change(|jira| jira.failing = Some(("issue/1/remotelink", 403)));
    assert!(login.web_links("1").await.is_err());
    setup.change(|jira| jira.has_no_links = true);
    assert_eq!(login.web_links("1").await.unwrap(), []);
}

#[tokio::test]
async fn adds_a_web_link_only_once() {
    let (setup, _, login) = logged_in(FakeJira {
        issues: vec![mine(1)],
        loses_responses: true,
        ..Default::default()
    })
    .await;
    let try_again = |mark: &str, url: &str, is_corrected: bool| {
        let link = NewWebLink {
            mark: mark.into(),
            url: url.into(),
            title: "Design".into(),
            is_corrected,
        };
        login.add_web_link("1", link)
    };
    let add = |mark: &str, url: &str| try_again(mark, url, false);
    let title = async || login.web_links("1").await.unwrap()[0].title.clone();

    setup.change(|jira| jira.intercepts_changes = Some("<html>Welcome</html>"));
    add("a", "https://example.com/tea").await.unwrap_err();
    setup.change(|jira| jira.intercepts_changes = None);
    add("a", "https://example.com/tea").await.unwrap_err();
    setup.change(|jira| {
        jira.loses_responses = false;
        jira.web_links[0]["object"]["title"] = "Changed by someone else".into();
    });
    add("a", "https://example.com/tea").await.unwrap();
    assert_eq!(title().await, "Changed by someone else");
    try_again("a", "https://example.com/tea", true)
        .await
        .unwrap();
    assert_eq!(title().await, "Design");
    let again = add("b", "HTTPS://example.com/tea").await;
    assert!(matches!(again, Err(WebLinkError::Known)));
    let mail = add("c", "mailto:tea@example.com").await;
    assert!(matches!(mail, Err(WebLinkError::NoWebsite)));

    let links = login.web_links("1").await.unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].url, "https://example.com/tea");
}

#[tokio::test]
async fn removes_only_the_web_link_that_the_user_has_seen() {
    let link = |id: u32| {
        let url = format!("https://example.com/{id}");
        json!({ "id": id, "object": { "url": url, "title": "Design" } })
    };
    let (setup, _, login) = logged_in(FakeJira {
        issues: vec![mine(1)],
        web_links: vec![link(1), link(2), link(3)],
        ..Default::default()
    })
    .await;
    let seen = login.web_links("1").await.unwrap();

    setup.change(|jira| jira.web_links[0]["object"]["url"] = "https://example.com/new".into());
    let changed = login.remove_web_link("1", &seen[0]).await;
    assert!(matches!(changed, Err(WebLinkError::Changed)));
    setup.change(|jira| jira.refusal = Some("No permission"));
    let refused = login.remove_web_link("1", &seen[1]).await.unwrap_err();
    assert!(refused.to_string().contains("No permission"));
    assert_eq!(login.web_links("1").await.unwrap().len(), 3);

    setup.change(|jira| jira.refusal = None);
    login.remove_web_link("1", &seen[1]).await.unwrap();
    // Someone else was faster.
    login.remove_web_link("1", &seen[1]).await.unwrap();
    setup.change(|jira| jira.loses_responses = true);
    login.remove_web_link("1", &seen[2]).await.unwrap();
    assert_eq!(login.web_links("1").await.unwrap().len(), 1);
}

#[tokio::test]
async fn loads_all_comments_page_by_page() {
    let comments = (0..130)
        .map(|index| json!({ "body": { "type": "doc", "version": index } }))
        .collect();
    let (_setup, _, login) = logged_in(FakeJira {
        issues: vec![FakeIssue {
            comments,
            ..mine(1)
        }],
        ..Default::default()
    })
    .await;

    let comments = login.comments("1").await.unwrap();

    let order: Vec<_> = comments
        .iter()
        .map(|c| c.body["version"].as_u64())
        .collect();
    assert_eq!(order, (0..130).map(Some).collect::<Vec<_>>());
}

#[tokio::test]
async fn misses_no_comment_when_someone_deletes_one_meanwhile() {
    let comments = (0..130).map(|index| json!({ "id": index.to_string(), "body": index }));
    let (_setup, _, login) = logged_in(FakeJira {
        issues: vec![FakeIssue {
            comments: comments.collect(),
            ..mine(1)
        }],
        loses_comments: true,
        ..Default::default()
    })
    .await;

    let comments = login.comments("1").await.unwrap();

    let order: Vec<_> = comments.iter().map(|c| c.body.as_u64().unwrap()).collect();
    assert_eq!(order, (0..130).collect::<Vec<_>>());
}

#[tokio::test]
async fn knows_which_comments_are_replies() {
    const LIST: &str = "/rest/api/3/comment/list";
    let comment = |id: &str, parent: Value| json!({ "id": id, "parentId": parent, "body": {} });
    let (setup, mut syncer, login) = logged_in(FakeJira {
        issues: vec![FakeIssue {
            comments: vec![comment("7", json!(null)), comment("8", json!(7))],
            ..mine(1)
        }],
        ..Default::default()
    })
    .await;
    let saved = |setup: &Setup| -> Vec<_> {
        let comments = setup.details("1").comments.into_iter();
        comments.map(|comment| comment.parent_id).collect()
    };
    let reply = || Some("7".to_owned());
    assert_eq!(saved(&setup), [None, reply()]);
    let all = login.comments("1").await.unwrap();
    assert_eq!(all[1].parent_id, reply());

    // Fettle only asks for comments that are new.
    setup.change(|jira| jira.issues[0].changed = true);
    sync(&mut syncer).await;
    assert_eq!(setup.requests_to(LIST).await, 1);
    let answer = |jira: &mut FakeJira, id: &str| {
        jira.issues[0].comments.push(comment(id, json!(7)));
        jira.issues[0].changed = true;
        jira.issues[0].version += 1;
    };
    setup.change(|jira| answer(jira, "9"));
    sync(&mut syncer).await;
    assert_eq!(saved(&setup), [None, reply(), reply()]);
    assert_eq!(setup.requests_to(LIST).await, 2);

    // Without an answer after a restart, everything else still arrives.
    setup.change(|jira| {
        answer(jira, "10");
        jira.failing = Some(("comment/list", 500));
    });
    sync(&mut setup.syncer()).await;
    assert_eq!(saved(&setup), [None, reply(), reply(), None]);
}

#[tokio::test]
async fn loads_the_whole_history_without_what_jira_only_notes_for_itself() {
    let rank = json!({ "field": "Rank", "from": "", "to": "", "toString": "Ranked higher" });
    let change = |id: &str, items: Value| {
        json!({
            "id": id, "author": { "accountId": "sam", "displayName": "Sam Potter" },
            "created": 1_767_000_000_000_i64, "items": items,
        })
    };
    let history = vec![
        change("1", json!([rank])),
        change(
            "2",
            json!([rank, {
                "field": "duedate", "fieldId": "duedate", "from": null, "fromString": null,
                "to": "2027-01-14", "toString": "2027-01-14 00:00:00.0",
            }]),
        ),
        change(
            "3",
            json!([
                { "field": "labels", "from": null, "fromString": "tea", "to": null, "toString": "" },
                {
                    "field": "Reviewer", "from": "[]", "fromString": "[]",
                    "to": "[sam, kim]", "toString": "[Sam Potter, Kim Kettle]",
                },
                {
                    "field": "softArchived", "from": "false", "fromString": null,
                    "to": "true", "toString": null,
                },
            ]),
        ),
    ];
    let (_setup, _, login) = logged_in(FakeJira {
        issues: vec![FakeIssue { history, ..mine(1) }, mine(2)],
        ..Default::default()
    })
    .await;

    let history = login.history("1").await.unwrap();

    let value = |id: Option<&str>, text: &str| {
        Some(HistoryValue {
            id: id.map(str::to_owned),
            text: text.into(),
        })
    };
    let ids: Vec<_> = history.iter().map(|entry| entry.id.as_str()).collect();
    assert_eq!(ids, ["2", "3"]);
    assert_eq!(history[0].author.as_ref().unwrap().name, "Sam Potter");
    let items: Vec<_> = history
        .into_iter()
        .flat_map(|entry| entry.items)
        .map(|item| (item.field, item.from, item.to))
        .collect();
    assert_eq!(
        items,
        [
            (
                "duedate".into(),
                None,
                value(Some("2027-01-14"), "2027-01-14 00:00:00.0")
            ),
            ("labels".into(), value(None, "tea"), None),
            (
                "Reviewer".into(),
                None,
                value(Some("[sam, kim]"), "Sam Potter, Kim Kettle")
            ),
            (
                "softArchived".into(),
                value(Some("false"), "false"),
                value(Some("true"), "true")
            ),
        ]
    );
    assert!(login.history("2").await.unwrap().is_empty());
}

#[tokio::test]
async fn issues_of_an_older_version_load_their_content_with_the_next_sync() {
    let fields = json!({ "attachment": [attachment("1", "a.png")] });
    let (setup, mut syncer, _) = logged_in(FakeJira {
        issues: vec![with_fields(1, fields), mine(2)],
        ..Default::default()
    })
    .await;
    let db = setup.connection();
    db.execute(
        "UPDATE issue_details SET content = NULL WHERE issue_id = '1'",
        [],
    )
    .unwrap();
    assert_eq!(setup.details("1").content, None);

    sync(&mut syncer).await;

    assert_eq!(content(&setup).attachments.len(), 1);
    // They come with the search that loads details anyway.
    assert_eq!(setup.jira().full_searches.last().unwrap(), "id in (1)");
}
