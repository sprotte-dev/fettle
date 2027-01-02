//! Everything about the files, links, comments and history of an issue that the user waits for.

use std::{collections::HashMap, path::Path};

use super::lookup::Login;
use crate::{
    files::Size,
    issue::{Attachment, Comment, HistoryEntry, LinkType, WebLink},
    jira::{
        JiraError,
        files::{DeletionError, TransferError},
        history::Entry,
        links::{NewWebLink, WebLinkError},
    },
};

/// What Fettle knows about a file in a text.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct FoundMedia {
    /// `None` unless it is certain, because another image would be worse than none.
    pub attachment: Option<Attachment>,
    /// The media IDs of attachments that were not known before.
    pub learned: HashMap<String, String>,
}

/// Finds a file in a text among the attachments, as far as their media IDs are known.
pub fn known_media<'a>(attachments: &'a [Attachment], media_id: &str) -> Option<&'a Attachment> {
    let is_same = |known: &String| known.eq_ignore_ascii_case(media_id);
    attachments
        .iter()
        .find(|attachment| attachment.media_id.as_ref().is_some_and(is_same))
}

impl Login {
    /// Finds the attachment that a text refers to. Texts only contain the ID of Atlassian's media
    /// service, so this asks Jira for the ID of one attachment after the other. Most texts also
    /// contain the name of the file, which decides where to begin.
    ///
    /// If Jira stops telling these IDs, a name that only one attachment has is enough. After an
    /// error it is not, but what Jira has told until then is not lost.
    pub async fn find_media(
        &self,
        attachments: &[Attachment],
        media_id: &str,
        name: Option<&str>,
    ) -> Result<FoundMedia, JiraError> {
        let has_name = |attachment: &&Attachment| Some(attachment.name.as_str()) == name;
        let mut found = FoundMedia::default();
        if let Some(attachment) = known_media(attachments, media_id) {
            found.attachment = Some(attachment.clone());
            return Ok(found);
        }
        let mut unknown: Vec<&Attachment> = attachments
            .iter()
            .filter(|attachment| attachment.media_id.is_none())
            .collect();
        unknown.sort_by_key(|attachment| !has_name(attachment));
        for attachment in unknown {
            let id = match self.jira.media_id(&attachment.id).await {
                Ok(Some(id)) => id,
                Ok(None) => continue,
                Err(error) if found.learned.is_empty() => return Err(error),
                Err(_) => return Ok(found),
            };
            let is_it = id.eq_ignore_ascii_case(media_id);
            found.learned.insert(attachment.id.clone(), id);
            if is_it {
                found.attachment = Some(attachment.clone());
                return Ok(found);
            }
        }
        let has_ids = !found.learned.is_empty()
            || attachments
                .iter()
                .any(|attachment| attachment.media_id.is_some());
        let mut with_name = attachments.iter().filter(has_name);
        if !has_ids && let (Some(only), None) = (with_name.next(), with_name.next()) {
            found.attachment = Some(only.clone());
        }
        Ok(found)
    }

    /// Fails when Jira does not list the attachments, because then the file may still be there.
    pub async fn has_attachment_named(
        &self,
        issue_id: &str,
        name: &str,
    ) -> Result<bool, JiraError> {
        self.jira.has_attachment_named(issue_id, name).await
    }

    /// How texts refer to an attachment. `None` when Jira does not tell.
    pub async fn media_id(&self, attachment_id: &str) -> Result<Option<String>, JiraError> {
        self.jira.media_id(attachment_id).await
    }

    pub async fn download(
        &self,
        attachment: &Attachment,
        size: Size,
        path: &Path,
    ) -> Result<(), TransferError> {
        self.jira
            .download(&attachment.id, size, attachment.size, path)
            .await
    }

    pub async fn download_picture(&self, address: &str, path: &Path) -> Result<(), TransferError> {
        self.jira.download_picture(address, path).await
    }

    /// See `JiraClient::attach`.
    pub async fn attach(
        &self,
        issue_id: &str,
        name: &str,
        mime_type: &str,
        path: &Path,
        on_progress: impl Fn(u64) + Send + Sync + 'static,
    ) -> Result<(), TransferError> {
        self.jira
            .attach(issue_id, name, mime_type, path, on_progress)
            .await
    }

    /// See `JiraClient::delete_attachment`.
    pub async fn delete_attachment(&self, issue_id: &str, id: &str) -> Result<(), DeletionError> {
        self.jira.delete_attachment(issue_id, id).await
    }

    /// Oldest first.
    pub async fn comments(&self, issue_id: &str) -> Result<Vec<Comment>, JiraError> {
        self.jira.comments(issue_id).await
    }

    /// Everything that was changed since someone has created the issue, oldest first.
    pub async fn history(&self, issue_id: &str) -> Result<Vec<HistoryEntry>, JiraError> {
        let found = self.jira.history(&[issue_id.to_owned()], &[]).await?;
        let entries = found.into_values().flatten();
        Ok(entries.filter_map(Entry::readable).collect())
    }

    /// The links to other websites, oldest first.
    pub async fn web_links(&self, issue_id: &str) -> Result<Vec<WebLink>, JiraError> {
        self.jira.web_links(issue_id).await
    }

    /// See `JiraClient::add_web_link`.
    pub async fn add_web_link(&self, issue_id: &str, link: NewWebLink) -> Result<(), WebLinkError> {
        self.jira.add_web_link(issue_id, link).await
    }

    /// See `JiraClient::remove_web_link`.
    pub async fn remove_web_link(
        &self,
        issue_id: &str,
        link: &WebLink,
    ) -> Result<(), WebLinkError> {
        self.jira.remove_web_link(issue_id, link).await
    }

    pub async fn link_types(&self) -> Result<Vec<LinkType>, JiraError> {
        self.jira.link_types().await
    }

    /// See `JiraClient::add_link`.
    pub async fn add_link(&self, type_id: &str, from: &str, to: &str) -> Result<(), JiraError> {
        self.jira.add_link(type_id, from, to).await
    }

    /// Also succeeds when someone else has removed it already.
    pub async fn remove_link(
        &self,
        issue_id: &str,
        other_id: &str,
        link_id: &str,
    ) -> Result<(), JiraError> {
        let removed = self.jira.remove_link(link_id, [issue_id, other_id]).await;
        let refusal = match removed {
            // Jira gives the same answer when the user is not allowed to remove it.
            Err(error @ JiraError::RequestFailed { status: 404, .. }) => error,
            result => return result,
        };
        let content = self.jira.issue(issue_id).await?.content.unwrap_or_default();
        if content.links.iter().any(|link| link.id == link_id) {
            return Err(refusal);
        }
        Ok(())
    }
}
