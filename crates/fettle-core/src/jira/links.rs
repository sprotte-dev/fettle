//! Links between issues and to other websites.

use reqwest::Method;
use serde::{Deserialize, de::IgnoredAny};
use serde_json::json;

use super::{
    JiraClient, JiraError,
    files::{is_not_found, was_never_sent},
};
use crate::issue::{LinkType, WebLink};

/// Marks the links that Fettle has added.
const LINK_MARK: &str = "dev.sprotte.fettle";

/// A link that the user wants to add.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewWebLink {
    /// Has to be the same when the user tries again. Jira then updates the link if it has arrived
    /// without an answer, instead of adding a second one.
    pub mark: String,
    pub url: String,
    pub title: String,
    /// The user has changed it since the last try, so it replaces what may have arrived.
    pub is_corrected: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum WebLinkError {
    #[error(transparent)]
    Jira(#[from] JiraError),
    #[error("This is not the address of a website.")]
    NoWebsite,
    #[error("The issue already has a link to this page.")]
    Known,
    #[error("Someone has changed this link in the meantime. Take another look at it.")]
    Changed,
}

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
        let links = self.raw_web_links(issue_id).await?;
        Ok(links.into_iter().filter_map(RawWebLink::read).collect())
    }

    async fn raw_web_links(&self, issue_id: &str) -> Result<Vec<RawWebLink>, JiraError> {
        let request = self.get(&web_links_path(issue_id));
        let mut links: Vec<RawWebLink> = match self.send(request).await {
            // Jira also answers like this when it blocks the network that the user is in.
            Err(JiraError::RequestFailed { status: 403, .. }) if self.has_no_links().await? => {
                Vec::new()
            }
            result => result?,
        };
        // Jira sends them in no order.
        links.sort_by_key(|link| link.id);
        Ok(links)
    }

    pub(crate) async fn add_web_link(
        &self,
        issue_id: &str,
        NewWebLink {
            mark,
            url,
            title,
            is_corrected,
        }: NewWebLink,
    ) -> Result<(), WebLinkError> {
        let new = WebLink::new(String::new(), &url, title).ok_or(WebLinkError::NoWebsite)?;
        let mark = format!("{LINK_MARK}={mark}");
        let (own, others): (Vec<_>, Vec<_>) = self
            .raw_web_links(issue_id)
            .await?
            .into_iter()
            .partition(|link| link.global_id.as_ref() == Some(&mark));
        // It has arrived. Sending it again could undo what someone else has changed since.
        if !own.is_empty() && !is_corrected {
            return Ok(());
        }
        if others
            .into_iter()
            .any(|link| link.read().is_some_and(|link| link.url == new.url))
        {
            return Err(WebLinkError::Known);
        }
        self.note_change(issue_id);
        let request = self
            .request(Method::POST, &web_links_path(issue_id))
            .json(&json!({
                "globalId": mark,
                "object": { "url": new.url, "title": new.title },
            }));
        // Something in between could answer with a page instead.
        self.send::<IgnoredAny>(request).await?;
        Ok(())
    }

    /// Removes exactly this link. Also succeeds when it is gone already.
    pub(crate) async fn remove_web_link(
        &self,
        issue_id: &str,
        link: &WebLink,
    ) -> Result<(), WebLinkError> {
        let find = async || {
            let links = self.web_links(issue_id).await?;
            Ok::<_, JiraError>(links.into_iter().find(|known| known.id == link.id))
        };
        match find().await? {
            None => return Ok(()),
            Some(known) if known != *link => return Err(WebLinkError::Changed),
            Some(_) => {}
        }
        let path = format!("{}/{}", web_links_path(issue_id), link.id);
        let Err(error) = self.delete(issue_id, &path).await else {
            return Ok(());
        };
        // It can be gone without an answer, or because someone else was faster.
        let is_unclear = !was_never_sent(&error) || is_not_found(&error);
        if is_unclear && matches!(find().await, Ok(None)) {
            return Ok(());
        }
        Err(error.into())
    }
}

fn web_links_path(issue_id: &str) -> String {
    format!("/rest/api/3/issue/{issue_id}/remotelink")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawWebLink {
    id: u64,
    global_id: Option<String>,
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
        let link = WebLink::new(self.id.to_string(), &self.object.url, self.object.title)?;
        Some(WebLink {
            summary: filled(self.object.summary),
            relation: filled(self.relationship),
            app: filled(self.application.name).or(filled(self.application.kind)),
            ..link
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkTypes {
    issue_link_types: Vec<LinkType>,
}
