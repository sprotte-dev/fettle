use fettle_core::issue::{Issue, parse_issues};

const SEARCH_RESPONSE: &str = include_str!("fixtures/search_response.json");

fn issue(key: &str, summary: &str, status: &str, priority: Option<&str>) -> Issue {
    Issue {
        key: key.into(),
        summary: summary.into(),
        status: status.into(),
        priority: priority.map(Into::into),
    }
}

#[test]
fn reads_all_issues_from_a_search_response() {
    let issues = parse_issues(SEARCH_RESPONSE).expect("the sample response is valid");

    assert_eq!(
        issues,
        [
            issue(
                "DEMO-1",
                "Kettle does not whistle",
                "In Progress",
                Some("High")
            ),
            issue("DEMO-2", "Order more tea", "To Do", None),
            issue("DEMO-3", "Descale the kettle", "Done", None),
        ]
    );
}

#[test]
fn returns_an_error_for_invalid_json() {
    assert!(parse_issues("<html>Not JSON</html>").is_err());
}
