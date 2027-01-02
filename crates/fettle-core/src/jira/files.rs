//! Files of attachments. Jira sends them from another server, which must never see the token.

use std::{io::Write, path::Path, time::Duration};

use futures_util::stream;
use reqwest::{
    Body, Method, Response, Url,
    header::LOCATION,
    multipart::{Form, Part},
};
use serde::Deserialize;
use tokio::{
    fs::File,
    io::{self, AsyncReadExt},
};

use super::{JiraClient, JiraError, TIMEOUT, execute, unless_refused};
use crate::files::{FileError, Size};

/// Jira needs one, the others are reserve.
const MOST_REDIRECTS: usize = 5;
/// Slower transfers are given up, in bytes per second.
const SLOWEST: u64 = 50_000;
const CHUNK: usize = 256 * 1024;
const UNKNOWN_TYPE: &str = "application/octet-stream";

#[derive(Debug, thiserror::Error)]
pub enum TransferError {
    #[error(transparent)]
    Jira(#[from] JiraError),
    #[error(transparent)]
    File(#[from] FileError),
    /// Jira may have the file, but has not said so.
    #[error("{0} The file may have arrived anyway, so look for it before you try again.")]
    Unclear(JiraError),
}

#[derive(Debug, thiserror::Error)]
pub enum DeletionError {
    /// The file is still there.
    #[error(transparent)]
    Refused(JiraError),
    #[error("{0} The file may be gone anyway. Delete it again to find out.")]
    Unclear(JiraError),
    #[error(
        "You cannot see this issue in Jira any more, so Fettle does not know whether the file is \
         gone."
    )]
    IssueHidden(JiraError),
}

impl JiraClient {
    /// Loads an attachment. `size` is what Jira says about it, to decide how long this may take.
    pub(crate) async fn download(
        &self,
        id: &str,
        variant: Size,
        size: u64,
        path: &Path,
    ) -> Result<(), TransferError> {
        let response = self.follow(self.locate(id, variant).await?, size).await?;
        self.write(response, path).await
    }

    /// Loads the picture of a person, which is not on the site of the user. Jira gives the address,
    /// and the token stays here.
    pub(crate) async fn download_picture(
        &self,
        address: &str,
        path: &Path,
    ) -> Result<(), TransferError> {
        let url = Url::parse(address).ok().filter(|url| self.is_safe(url));
        let url = url.ok_or(JiraError::NoSafeAddress)?;
        let response = self.fetch(url, 0).await?;
        self.write(self.follow(response, 0).await?, path).await
    }

    async fn write(&self, mut response: Response, path: &Path) -> Result<(), TransferError> {
        let mut file = std::fs::File::create(path).map_err(FileError)?;
        while let Some(chunk) = response.chunk().await.map_err(|e| self.network_error(e))? {
            file.write_all(&chunk).map_err(FileError)?;
        }
        Ok(())
    }

    /// How texts refer to an attachment. Jira does not document it, but the address that it
    /// redirects to contains the ID. `None` when it does not, or when the file is gone.
    pub(crate) async fn media_id(&self, id: &str) -> Result<Option<String>, JiraError> {
        let answer = unless_refused(self.locate(id, Size::Full).await)?;
        Ok(answer.and_then(|answer| media_id(&self.target(&answer).ok()??)))
    }

    /// Asks where an attachment is. The answer is usually a redirect.
    async fn locate(&self, id: &str, variant: Size) -> Result<Response, JiraError> {
        let request = match variant {
            Size::Full => self.get(&format!("/rest/api/3/attachment/content/{id}")),
            Size::Small => self
                .get(&format!("/rest/api/3/attachment/thumbnail/{id}"))
                .query(&[
                    ("width", "96"),
                    ("height", "96"),
                    ("fallbackToDefault", "false"),
                ]),
        };
        let response = execute(request, true).await;
        let response = response.map_err(|e| self.network_error(e))?;
        if response.status().is_redirection() {
            return Ok(response);
        }
        self.check(response).await
    }

    /// Follows redirects without the token.
    async fn follow(&self, mut response: Response, size: u64) -> Result<Response, JiraError> {
        for _ in 0..MOST_REDIRECTS {
            let Some(target) = self.target(&response)? else {
                break;
            };
            response = self.fetch(target, size).await?;
        }
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }
        // This is not about the login, whatever the status says.
        Err(JiraError::RequestFailed {
            status: status.as_u16(),
            message: "The file is not available. Try again in a moment.".to_owned(),
        })
    }

    async fn fetch(&self, url: Url, size: u64) -> Result<Response, JiraError> {
        let host = url.host_str().unwrap_or_default().to_owned();
        let request = self.http.get(url).timeout(patience(size));
        let response = execute(request, false).await;
        response.map_err(|source| JiraError::Unreachable { host, source })
    }

    /// A simulated Jira has no certificate.
    fn is_safe(&self, url: &Url) -> bool {
        url.scheme() == "https" || self.site.scheme() == "http"
    }

    /// Where the response redirects to, or `None` when it does not.
    fn target(&self, response: &Response) -> Result<Option<Url>, JiraError> {
        if !response.status().is_redirection() {
            return Ok(None);
        }
        let location = response.headers().get(LOCATION);
        let target = location
            .and_then(|location| location.to_str().ok())
            .and_then(|location| response.url().join(location).ok())
            .filter(|url| self.is_safe(url));
        target.map(Some).ok_or(JiraError::NoSafeAddress)
    }

    /// Adds a file to an issue. `on_progress` receives the number of bytes that are on their way.
    pub(crate) async fn attach(
        &self,
        issue_id: &str,
        name: &str,
        mime_type: &str,
        path: &Path,
        on_progress: impl Fn(u64) + Send + Sync + 'static,
    ) -> Result<(), TransferError> {
        let file = File::open(path).await.map_err(FileError)?;
        let size = file.metadata().await.map_err(FileError)?.len();
        // Jira would only say so after it has received the whole file.
        let settings: Settings = self.send(self.get("/rest/api/3/attachment/meta")).await?;
        if !settings.enabled {
            return Err(JiraError::AttachmentsOff.into());
        }
        if let Some(limit) = settings.upload_limit.filter(|limit| size > *limit) {
            return Err(JiraError::FileTooBig { limit }.into());
        }

        let is_valid = Part::text("").mime_str(mime_type).is_ok();
        let mime_type = if is_valid { mime_type } else { UNKNOWN_TYPE };
        let part = Part::stream_with_length(read(file, on_progress), size)
            .file_name(name.to_owned())
            .mime_str(mime_type)
            .expect("the type is valid");
        self.note_change(issue_id);
        let request = self
            .request(
                Method::POST,
                &format!("/rest/api/3/issue/{issue_id}/attachments"),
            )
            .header("X-Atlassian-Token", "no-check")
            .multipart(Form::new().part("file", part))
            .timeout(patience(size));
        match self.respond(request).await {
            Ok(_) => Ok(()),
            Err(error) if was_never_sent(&error) => Err(error.into()),
            Err(error) => Err(TransferError::Unclear(error)),
        }
    }

    /// Nobody can bring the file back. Also succeeds when it was already gone.
    pub(crate) async fn delete_attachment(
        &self,
        issue_id: &str,
        id: &str,
    ) -> Result<(), DeletionError> {
        let path = format!("/rest/api/3/attachment/{id}");
        let Err(error) = self.delete(issue_id, &path).await else {
            return Ok(());
        };
        if was_never_sent(&error) && !is_not_found(&error) {
            return Err(DeletionError::Refused(error));
        }
        match self.has_attachment(issue_id, |file| file.id == id).await {
            Ok(false) => Ok(()),
            Ok(true) => Err(DeletionError::Refused(error)),
            Err(hidden) if is_not_found(&hidden) => Err(DeletionError::IssueHidden(hidden)),
            Err(_) => Err(DeletionError::Unclear(error)),
        }
    }

    /// Asks for the issue, because Jira says the same about a file that is gone and one that the
    /// user cannot see.
    async fn has_attachment(
        &self,
        issue_id: &str,
        is_it: impl Fn(&AttachedFile) -> bool,
    ) -> Result<bool, JiraError> {
        let request = self
            .get(&format!("/rest/api/3/issue/{issue_id}"))
            .query(&[("fields", "attachment")]);
        let issue: IssueFiles = self.send(request).await?;
        let files = issue.fields.attachment;
        // Without the list, nothing says that the file is gone.
        let files = files.ok_or(JiraError::IncompleteResults)?;
        Ok(files.iter().any(is_it))
    }

    pub(crate) async fn has_attachment_named(
        &self,
        issue_id: &str,
        name: &str,
    ) -> Result<bool, JiraError> {
        self.has_attachment(issue_id, |file| file.filename == name)
            .await
    }
}

pub(super) fn is_not_found(error: &JiraError) -> bool {
    matches!(
        error,
        JiraError::SiteNotFound(_) | JiraError::RequestFailed { status: 404, .. }
    )
}

/// Whether the request has certainly changed nothing.
pub(super) fn was_never_sent(error: &JiraError) -> bool {
    match error {
        JiraError::Unreachable { source, .. } => source.is_connect(),
        JiraError::TimedOut(_) | JiraError::Unconfirmed => false,
        JiraError::RequestFailed { status, .. } => *status < 500,
        // The other answers all come before Jira accepts anything.
        _ => true,
    }
}

fn read(file: File, on_progress: impl Fn(u64) + Send + Sync + 'static) -> Body {
    Body::wrap_stream(stream::try_unfold((file, 0), move |(mut file, sent)| {
        on_progress(sent);
        async move {
            let mut chunk = vec![0; CHUNK];
            let count = file.read(&mut chunk).await?;
            chunk.truncate(count);
            let next = (file, sent + count as u64);
            Ok::<_, io::Error>((count > 0).then_some((chunk, next)))
        }
    }))
}

fn patience(size: u64) -> Duration {
    TIMEOUT + Duration::from_secs(size / SLOWEST)
}

/// The ID in an address like `https://api.media.atlassian.com/file/<ID>/binary`.
fn media_id(url: &Url) -> Option<String> {
    let mut parts = url.path_segments()?;
    parts.find(|part| *part == "file")?;
    let id = parts.next()?;
    let is_part_of_id = |letter: u8| letter.is_ascii_hexdigit() || letter == b'-';
    (id.len() == 36 && id.bytes().all(is_part_of_id)).then(|| id.to_ascii_lowercase())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    enabled: bool,
    upload_limit: Option<u64>,
}

#[derive(Deserialize)]
struct IssueFiles {
    fields: FileFields,
}

#[derive(Deserialize)]
struct FileFields {
    attachment: Option<Vec<AttachedFile>>,
}

#[derive(Deserialize)]
struct AttachedFile {
    id: String,
    filename: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::Credentials;

    #[tokio::test]
    async fn rejects_a_local_file_as_a_picture_address() {
        let jira = JiraClient::new(&Credentials {
            site: "https://example.atlassian.net".into(),
            email: "demo@example.com".into(),
            token: "token".into(),
            token_expires: None,
        })
        .unwrap();
        let file = tempfile::NamedTempFile::new().unwrap();

        let result = jira
            .download_picture("file:///etc/hosts", file.path())
            .await;

        assert!(matches!(
            result,
            Err(TransferError::Jira(JiraError::NoSafeAddress))
        ));
    }

    #[test]
    fn finds_the_media_id_in_the_address_of_a_file() {
        let find = |url: &str| media_id(&url.parse().unwrap());
        let id = "ff4a5337-ab17-4572-ac66-04e3d869d92a";

        assert_eq!(
            find(&format!(
                "https://api.media.atlassian.com/file/{id}/binary?token=a&name=b.png"
            )),
            Some(id.into())
        );
        assert_eq!(find("https://api.media.atlassian.com/file/12/binary"), None);
        assert_eq!(find(&format!("https://example.com/other/{id}")), None);
    }
}
