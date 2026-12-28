//! How the simulated Jira answers questions about its saved filters.

use serde_json::{Value, json};
use wiremock::{Request, ResponseTemplate};

use super::{FakeFilter, FakeJira, ok, page, refused};

impl FakeJira {
    pub(super) fn answer_filter(&self, path: &str, request: &Request) -> ResponseTemplate {
        let filters = self.filters.iter();
        match path {
            "favourite" => ok(filters
                .filter(|filter| filter.is_favourite)
                .map(filter_json)
                .collect()),
            "search" => {
                let mut query = request.url.query_pairs();
                let (_, name) = query.find(|(key, _)| key == "filterName").unwrap();
                let found = filters
                    .filter(|filter| filter.name.to_lowercase().contains(&name.to_lowercase()));
                page(found.map(filter_json).collect())
            }
            id => match self.filters.iter().find(|f| f.id.to_string() == id) {
                Some(filter) => ok(filter_json(filter)),
                None => refused("The selected filter is not available to you."),
            },
        }
    }

    /// `None` when the search is not about one of the saved filters.
    pub(super) fn search_filter(&mut self, request: &Request) -> Option<ResponseTemplate> {
        let mut query = request.url.query_pairs();
        let (_, jql) = query.find(|(key, _)| key == "jql")?;
        let filter = self.filters.iter().find(|filter| {
            let jql = jql.trim_start_matches('(');
            jql.strip_prefix(&format!("filter = {}", filter.id))
                .is_some_and(|rest| rest.starts_with([' ', ')']))
        })?;
        let found = filter.issues.iter().filter(|id| {
            let issue = self.issues.iter().find(|issue| issue.id == **id);
            issue.is_some_and(|issue| issue.changed || !jql.contains("updated >= -"))
        });
        let found: Vec<Value> = found.map(|id| json!({ "id": id.to_string() })).collect();
        self.filter_searches.push(jql.into_owned());
        Some(ok(json!({ "issues": found, "isLast": true })))
    }
}

fn filter_json(filter: &FakeFilter) -> Value {
    json!({ "id": filter.id.to_string(), "name": filter.name, "jql": filter.jql })
}
