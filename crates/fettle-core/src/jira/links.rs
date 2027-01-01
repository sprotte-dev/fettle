//! Links between issues and to other websites.

use reqwest::{Method, Url};
use serde::Deserialize;
use serde_json::json;

use super::{JiraClient, JiraError};
use crate::issue::{LinkType, WebLink};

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

    /// The links to other websites, oldest first. None when links are turned off on this site.
    pub(crate) async fn web_links(&self, issue_id: &str) -> Result<Vec<WebLink>, JiraError> {
        let request = self.get(&format!("/rest/api/3/issue/{issue_id}/remotelink"));
        let mut links: Vec<RawWebLink> = match self.send(request).await {
            // Jira also answers like this when it blocks the network that the user is in.
            Err(JiraError::RequestFailed { status: 403, .. }) if self.has_no_links().await? => {
                Vec::new()
            }
            result => result?,
        };
        // Jira sends them in no order.
        links.sort_by_key(|link| link.id);
        Ok(links.into_iter().filter_map(RawWebLink::read).collect())
    }
}

#[derive(Deserialize)]
struct RawWebLink {
    id: u64,
    #[serde(default)]
    application: RawApplication,
    relationship: Option<String>,
    object: RawPage,
}

/// Empty when a person has added the link.
#[derive(Default, Deserialize)]
struct RawApplication {
    #[serde(rename = "type")]
    kind: Option<String>,
    name: Option<String>,
}

/// It also has the addresses of icons, which belong to other websites.
#[derive(Deserialize)]
struct RawPage {
    url: String,
    title: String,
    summary: Option<String>,
}

impl RawWebLink {
    /// `None` for an address that is not one of a website. Jira does not take such links.
    fn read(self) -> Option<WebLink> {
        let filled = |text: Option<String>| text.filter(|text| !text.trim().is_empty());
        let url = Url::parse(&self.object.url).ok()?;
        if !matches!(url.scheme(), "http" | "https") {
            return None;
        }
        let host = url.host_str()?;
        Some(WebLink {
            id: self.id.to_string(),
            host: match url.port() {
                Some(port) => format!("{host}:{port}"),
                None => host.to_owned(),
            },
            url: url.to_string(),
            title: self.object.title,
            summary: filled(self.object.summary),
            relation: filled(self.relationship),
            app: filled(self.application.name).or(filled(self.application.kind)),
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkTypes {
    issue_link_types: Vec<LinkType>,
}
