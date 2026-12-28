//! Links between issues.

use reqwest::Method;
use serde::Deserialize;
use serde_json::json;

use super::{JiraClient, JiraError};
use crate::issue::LinkType;

impl JiraClient {
    /// Every way to link two issues on this site.
    pub(crate) async fn link_types(&self) -> Result<Vec<LinkType>, JiraError> {
        let answer: LinkTypes = self.send(self.get("/rest/api/3/issueLinkType")).await?;
        Ok(answer.issue_link_types)
    }

    /// Links the issues so that `from` does to `to` what the type calls `outward`. Jira ignores a
    /// link that exists already.
    ///
    /// The fields name the ends of the link like the answer for an issue does: the page of `from`
    /// shows `to` as its `outwardIssue`.
    pub(crate) async fn add_link(
        &self,
        type_id: &str,
        from: &str,
        to: &str,
    ) -> Result<(), JiraError> {
        self.note_change(from);
        self.note_change(to);
        let request = self
            .request(Method::POST, "/rest/api/3/issueLink")
            .json(&json!({
                "type": { "id": type_id },
                "inwardIssue": { "id": from },
                "outwardIssue": { "id": to },
            }));
        self.respond(request).await?;
        Ok(())
    }

    /// `issue_ids` are the two issues that it links.
    pub(crate) async fn remove_link(
        &self,
        link_id: &str,
        issue_ids: [&str; 2],
    ) -> Result<(), JiraError> {
        for id in issue_ids {
            self.note_change(id);
        }
        let path = format!("/rest/api/3/issueLink/{link_id}");
        self.respond(self.request(Method::DELETE, &path)).await?;
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkTypes {
    issue_link_types: Vec<LinkType>,
}
