//! Fields that a team has added, from a simulated Jira.

use fettle_core::fields::{FieldValue, FilledField};
use serde_json::json;

use crate::{
    fake_jira::{FakeIssue, FakeJira, SAM, Setup, mine, sam},
    sync,
};

async fn with_reviewer() -> Setup {
    Setup::new(FakeJira {
        issues: vec![FakeIssue {
            fields: json!({
                "customfield_7": { "accountId": SAM, "displayName": "Sam Potter" },
                "customfield_8": null,
            }),
            ..mine(1)
        }],
        custom_fields: vec![
            ("customfield_7", "Reviewer", "userpicker"),
            ("customfield_8", "Severity", "select"),
        ],
        ..Default::default()
    })
    .await
}

fn filled(setup: &Setup) -> Option<Vec<FilledField>> {
    setup.details("1").content.unwrap().fields
}

#[tokio::test]
async fn a_sync_loads_filled_fields_and_opening_the_issue_tells_the_others() {
    let setup = with_reviewer().await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;

    let fields = filled(&setup).unwrap();
    assert_eq!(fields.len(), 1);
    assert_eq!(fields[0].field.name, "Reviewer");
    assert_eq!(fields[0].value, FieldValue::People(vec![sam()]));
    assert_eq!(setup.details("1").content.unwrap().form, None);

    let loaded = syncer.login().unwrap().issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    let form = setup.details("1").content.unwrap().form.unwrap();
    let names: Vec<_> = form.fields.iter().map(|field| &field.field.name).collect();
    assert_eq!(names, ["Reviewer", "Severity"]);
}

#[tokio::test]
async fn loads_the_fields_of_issues_that_an_older_version_has_saved() {
    let setup = with_reviewer().await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    setup
        .connection()
        .execute(
            "UPDATE issue_details SET content = json_remove(content, '$.fields', '$.form')",
            [],
        )
        .unwrap();
    assert_eq!(filled(&setup), None);

    // Nothing has changed in Jira.
    setup.change(|_| {});
    sync(&mut syncer).await;

    assert_eq!(filled(&setup).unwrap().len(), 1);
}
