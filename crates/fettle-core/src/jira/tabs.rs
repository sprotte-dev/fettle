//! The tabs that Jira's own page of an issue has for its fields. The REST API only tells admins
//! about them, so this asks for what Jira's own dialog for editing an issue shows.

use std::collections::BTreeMap;

use reqwest::Method;
use serde::Deserialize;

use super::{JiraClient, JiraError, unless_refused};
use crate::{fields::FieldTab, issue::Issue};

impl JiraClient {
    /// `None` when Jira has already told them for an issue of this project and type, or when the
    /// user must not change this one.
    pub(crate) async fn tabs(&self, issue: &Issue) -> Result<Option<Vec<FieldTab>>, JiraError> {
        let (Some(project), Some(kind)) = (&issue.fields.project, &issue.fields.kind) else {
            return Ok(None);
        };
        let shared_by = (project.id.clone(), kind.id.clone());
        let known = || self.known_tabs.lock().expect("no earlier use panicked");
        if known().contains(&shared_by) {
            return Ok(None);
        }
        let request = self
            .request(Method::GET, "/secure/QuickEditIssue!default.jspa")
            .query(&[("issueId", issue.id.as_str()), ("decorator", "none")]);
        let dialog: Option<Dialog> = unless_refused(self.send(request).await)?;
        if dialog.is_some() {
            known().insert(shared_by);
        }
        Ok(dialog.map(Dialog::tabs))
    }
}

#[derive(Deserialize)]
struct Dialog {
    fields: Vec<DialogField>,
}

#[derive(Deserialize)]
struct DialogField {
    id: String,
    tab: Tab,
}

#[derive(Deserialize)]
struct Tab {
    label: String,
    position: usize,
}

impl Dialog {
    fn tabs(self) -> Vec<FieldTab> {
        let mut tabs = BTreeMap::new();
        for DialogField { id, tab } in self.fields {
            let named = || FieldTab {
                name: tab.label,
                fields: Vec::new(),
            };
            let tab = tabs.entry(tab.position).or_insert_with(named);
            tab.fields.push(id);
        }
        tabs.into_values().collect()
    }
}
