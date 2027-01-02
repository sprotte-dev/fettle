//! Files of attachments. The window never gets the token, so everything it shows or sends goes
//! through here.

use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::{
    app,
    files::{self, Cache, FileError, Preview, Size},
    issue::Attachment,
    jira::files::{DeletionError, TransferError},
    log,
    store::StoreError,
    sync::files::known_media,
};
use tauri::{
    AppHandle, Manager, State, Url,
    http::{Response, StatusCode, header},
    ipc::{Channel, InvokeBody, Request},
};
use tokio::sync::{Mutex as AsyncMutex, Semaphore};

use crate::{
    LocalStore,
    commands::issue::load,
    is_demo,
    sync::{self, Background},
};

/// Addresses with this scheme show images and PDF files in the window. The content security policy
/// allows it for nothing else.
pub const SCHEME: &str = "fettle-file";
/// More at once would get in the way of the sync.
const MOST_DOWNLOADS: usize = 4;
/// Gravatar keeps the address when someone changes their picture.
const LONGEST_PICTURE_AGE: Duration = Duration::from_secs(24 * 60 * 60);
/// Says which upload a part of a file belongs to.
const UPLOAD_HEADER: &str = "fettle-upload";
const NOT_ATTACHED: &str = "This file is not attached any more.";
/// How long a deleted file that another app has open waits for the next try.
const DELETION_PAUSE: Duration = Duration::from_secs(30);

pub struct Files {
    cache: Cache,
    downloads: Semaphore,
    /// A list of many people must not hold up an attachment.
    picture_downloads: Semaphore,
    /// Several images of one text must not ask Jira for the same IDs at the same time.
    finding_media: AsyncMutex<()>,
    /// Trying again once is enough for all deletions.
    finishing_deletions: Arc<AsyncMutex<()>>,
    uploads: Mutex<Uploads>,
}

impl Default for Files {
    fn default() -> Self {
        Self {
            cache: Cache::new(app::files()),
            downloads: Semaphore::new(MOST_DOWNLOADS),
            picture_downloads: Semaphore::new(MOST_DOWNLOADS),
            finding_media: AsyncMutex::default(),
            finishing_deletions: Arc::default(),
            uploads: Mutex::default(),
        }
    }
}

impl Files {
    pub fn cache(&self) -> Cache {
        self.cache.clone()
    }
}

/// Files that the window is handing over.
#[derive(Default)]
struct Uploads {
    waiting: HashMap<u32, Upload>,
    latest_id: u32,
}

struct Upload {
    /// Whose issue it is.
    account: String,
    issue_id: String,
    name: String,
    mime_type: String,
    path: PathBuf,
}

/// Answers a request for an image or a PDF file. That is the picture of a `person`, or something in an
/// `issue`: either `attachment` or `media` with a `name`. With `small`, an image is only as large as a
/// list needs. Everything else, and what belongs to another account, does not exist.
pub async fn show_file(app: &AppHandle, url: &str) -> Response<Vec<u8>> {
    let url: Option<Url> = url.parse().ok();
    let query = url.map(|url| url.query_pairs().into_owned().collect());
    let query: HashMap<String, String> = query.unwrap_or_default();
    let (shown, caching) = match query.get("person") {
        // Lists show the same people again and again. The address also has the account. Only Windows
        // may write this to the disk, where it would still be after the user has left the account.
        Some(id) => {
            let caching = if cfg!(windows) {
                "no-store"
            } else {
                "max-age=3600"
            };
            (find_picture(app, &query, id).await, caching)
        }
        // Issues of another account can have the same IDs.
        None => (find_shown(app, &query).await, "no-store"),
    };
    let response = Response::builder().header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    let response = match shown {
        Some((kind, bytes)) => response
            .header(header::CONTENT_TYPE, kind)
            .header(header::CACHE_CONTROL, caching)
            .body(bytes),
        None => response
            .status(StatusCode::NOT_FOUND)
            .header(header::CACHE_CONTROL, "no-store")
            .body(Vec::new()),
    };
    response.expect("the headers are valid")
}

/// The type of a file and what is in it.
type Shown = (&'static str, Vec<u8>);

async fn find_picture(
    app: &AppHandle,
    query: &HashMap<String, String>,
    person_id: &str,
) -> Option<Shown> {
    let account = query.get("account")?;
    let store = app.state::<LocalStore>();
    let address = store
        .read(account, |store| store.picture(person_id))
        .ok()??;
    read_image(&fetch(app, account, Wanted::Picture(&address)).await.ok()?)
}

fn read_image(path: &Path) -> Option<Shown> {
    let bytes = fs::read(path).ok()?;
    Some((files::image_type(&bytes)?, bytes))
}

fn read_pdf(path: &Path) -> Option<Shown> {
    let bytes = fs::read(path).ok()?;
    files::is_pdf(&bytes).then_some(("application/pdf", bytes))
}

async fn find_shown(app: &AppHandle, query: &HashMap<String, String>) -> Option<Shown> {
    let issue_id = query.get("issue")?;
    let account = query.get("account")?;
    let attachments = attachments_of(app, account, issue_id).ok()?;
    let attachment = match (query.get("attachment"), query.get("media")) {
        (Some(id), _) => attachments.into_iter().find(|known| known.id == *id)?,
        (None, media_id) => {
            let name = query.get("name").map(String::as_str);
            find_media(app, account, issue_id, media_id?, name).await?
        }
    };
    let is_image = attachment.is_image;
    if !is_image && files::is_too_large(&attachment.name, attachment.size) {
        return None;
    }
    let size = if is_image && query.contains_key("small") {
        Size::Small
    } else {
        Size::Full
    };
    let wanted = Wanted::Attachment(&attachment, size);
    let path = fetch(app, account, wanted).await.ok()?;
    if is_image {
        read_image(&path)
    } else {
        read_pdf(&path)
    }
}

/// Fails when the user has switched to another account than the window still shows.
fn attachments_of(
    app: &AppHandle,
    account: &str,
    issue_id: &str,
) -> Result<Vec<Attachment>, String> {
    app.state::<LocalStore>()
        .read(account, |store| store.attachments(issue_id))
}

/// `None` unless the attachment is certain.
async fn find_media(
    app: &AppHandle,
    account: &str,
    issue_id: &str,
    media_id: &str,
    name: Option<&str>,
) -> Option<Attachment> {
    let files = app.state::<Files>();
    let _turn = files.finding_media.lock().await;
    // The one before may have found out.
    let attachments = attachments_of(app, account, issue_id).ok()?;
    if let Some(attachment) = known_media(&attachments, media_id) {
        return Some(attachment.clone());
    }
    if attachments.iter().all(|known| known.media_id.is_some()) {
        return None;
    }
    let store = app.state::<LocalStore>();
    let login = app
        .state::<Background>()
        .login_for_account(&store, account)
        .ok()?;
    let found = login.find_media(&attachments, media_id, name).await.ok()?;
    if !found.learned.is_empty()
        && let Ok(changed) = store.write(account, |store| {
            store.save_media_ids(account, issue_id, &found.learned)
        })
    {
        sync::notify(app, account, changed);
    }
    found.attachment
}

/// What `fetch` can download.
#[derive(Clone, Copy)]
enum Wanted<'a> {
    Attachment(&'a Attachment, Size),
    /// The address of the picture of a person.
    Picture(&'a str),
}

/// The file on this Mac, which is downloaded first if necessary.
async fn fetch(app: &AppHandle, account: &str, wanted: Wanted<'_>) -> Result<PathBuf, String> {
    let files = app.state::<Files>();
    let (id, size, downloads) = match wanted {
        Wanted::Attachment(attachment, size) => (attachment.id.clone(), size, &files.downloads),
        Wanted::Picture(address) => (
            files::picture_id(address),
            Size::Small,
            &files.picture_downloads,
        ),
    };
    let known = || files.cache.find(account, &id, size);
    let is_current = |path: &PathBuf| match wanted {
        Wanted::Attachment(..) => true,
        Wanted::Picture(_) => age(path).is_some_and(|age| age < LONGEST_PICTURE_AGE),
    };
    if let Some(path) = known().filter(is_current) {
        return Ok(path);
    }
    let _turn = downloads.acquire().await;
    if let Some(path) = known().filter(is_current) {
        return Ok(path);
    }
    let downloaded = download(app, account, &id, size, wanted).await;
    // An old picture is better than none.
    downloaded.or_else(|error| known().ok_or(error))
}

/// How long ago the file was downloaded. Looking at it only changes when it was modified.
fn age(path: &Path) -> Option<Duration> {
    fs::metadata(path).ok()?.created().ok()?.elapsed().ok()
}

async fn download(
    app: &AppHandle,
    account: &str,
    id: &str,
    size: Size,
    wanted: Wanted<'_>,
) -> Result<PathBuf, String> {
    let cache = app.state::<Files>().cache();
    let store = app.state::<LocalStore>();
    let login = app
        .state::<Background>()
        .login_for_account(&store, account)?;
    let unfinished = cache.unfinished().map_err(text)?;
    let deletions = cache.deletions(account, id);
    let (downloaded, name) = match wanted {
        Wanted::Attachment(attachment, size) => (
            login.download(attachment, size, &unfinished).await,
            &*attachment.name,
        ),
        Wanted::Picture(address) => (
            login.download_picture(address, &unfinished).await,
            "picture",
        ),
    };
    let keep = || {
        downloaded
            .and_then(|()| {
                // A deleted file must not come back.
                let kept = cache.unless_deleted(deletions, login.account(), id, || {
                    cache.keep(&unfinished, login.account(), id, size, name)
                });
                kept.transpose().map_err(TransferError::from)
            })
            .inspect_err(|error| log::failed("Loading a file", error))
            .map_err(text)
            .and_then(|kept| kept.ok_or(NOT_ATTACHED.into()))
    };
    let path = unless_left(&cache, &store, login.account(), keep);
    if path.is_err() {
        // There may be nothing.
        let _ = fs::remove_file(&unfinished);
    }
    path
}

/// Keeps a download, unless the user has left the account meanwhile. Its other files are gone then, so
/// a late one has to go as well.
fn unless_left(
    cache: &Cache,
    store: &LocalStore,
    account: &str,
    keep: impl FnOnce() -> Result<PathBuf, String>,
) -> Result<PathBuf, String> {
    // Not `read`, because a database that fails says nothing about the account.
    let is_current = || {
        let state = store.state()?;
        Ok::<_, String>(state.is_some_and(|state| state.account == account))
    };
    // Before, because a late file must not push out those of another account. After, because the
    // user can leave while it is kept.
    if is_current()? {
        let path = keep();
        if is_current()? {
            return path;
        }
    }
    cache.forget(account);
    Err(text(StoreError::OtherAccount))
}

fn text(error: impl ToString) -> String {
    error.to_string()
}

fn find_attachment(
    app: &AppHandle,
    account: &str,
    issue_id: &str,
    id: &str,
) -> Result<Attachment, String> {
    let attachments = attachments_of(app, account, issue_id)?;
    let attachment = attachments.into_iter().find(|known| known.id == id);
    attachment.ok_or(NOT_ATTACHED.into())
}

async fn find_and_fetch(
    app: &AppHandle,
    account: &str,
    issue_id: &str,
    id: &str,
) -> Result<(Attachment, PathBuf), String> {
    let attachment = find_attachment(app, account, issue_id, id)?;
    let path = fetch(app, account, Wanted::Attachment(&attachment, Size::Full)).await?;
    Ok((attachment, path))
}

/// Finds out how the window can show a file that is not an image, and downloads it for that.
#[tauri::command]
pub async fn preview_attachment(
    app: AppHandle,
    account: String,
    issue_id: String,
    id: String,
) -> Result<Preview, String> {
    let attachment = find_attachment(&app, &account, &issue_id, &id)?;
    if files::is_too_large(&attachment.name, attachment.size) {
        return Ok(Preview::TooLarge);
    }
    let path = fetch(&app, &account, Wanted::Attachment(&attachment, Size::Full)).await?;
    files::preview(&path).map_err(text)
}

/// Opens a file with its default app. What could be a program is only shown in the Finder, which
/// returns `false`.
#[tauri::command]
pub async fn open_attachment(
    app: AppHandle,
    account: String,
    issue_id: String,
    id: String,
) -> Result<bool, String> {
    let (_, path) = find_and_fetch(&app, &account, &issue_id, &id).await?;
    if files::is_harmless(&path) {
        tauri_plugin_opener::open_path(path, None::<&str>).map_err(text)?;
        return Ok(true);
    }
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(text)?;
    Ok(false)
}

/// Saves a file in the Downloads folder and returns its name there.
#[tauri::command]
pub async fn save_attachment(
    app: AppHandle,
    account: String,
    issue_id: String,
    id: String,
) -> Result<String, String> {
    let (attachment, path) = find_and_fetch(&app, &account, &issue_id, &id).await?;
    let downloads = app.path().download_dir().map_err(text)?;
    files::save_copy(&path, &downloads, &attachment.name)
        .inspect_err(|error| log::failed("Saving a file", error))
        .map_err(text)
}

/// Deletes a file in Jira and on this computer. Returns `false` when another app has it open, so that
/// its copy only goes later.
#[tauri::command]
pub async fn delete_attachment(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    issue_id: String,
    id: String,
) -> Result<bool, String> {
    let login = if is_demo() {
        None
    } else {
        let login = background.login_for_account(&store, &account)?;
        let deleted = login.delete_attachment(&issue_id, &id).await;
        if let Err(error) = deleted.inspect_err(|error| log::failed("Deleting a file", error)) {
            // If Jira still has it, the next look at it loads it again.
            if !matches!(error, DeletionError::Refused(_)) {
                delete_copies(&app, &account, &id);
            }
            return Err(text(error));
        }
        Some(login)
    };
    let is_gone = delete_copies(&app, &account, &id);
    // Jira has done it, so nothing from here on is a failure. The next sync corrects what is left.
    if let Ok(changed) = store.write(&account, |store| {
        store.remove_attachment(&account, &issue_id, &id)
    }) {
        sync::notify(&app, &account, changed);
    }
    if let Some(login) = login {
        // An answer to an earlier request may have brought the file back. Nobody has to wait for that.
        tauri::async_runtime::spawn(async move {
            let _ = load(&app, &app.state::<LocalStore>(), &login, &issue_id).await;
        });
    }
    Ok(is_gone)
}

/// Returns `false` when another app has one open. It goes as soon as that is over.
fn delete_copies(app: &AppHandle, account: &str, id: &str) -> bool {
    let is_gone = app.state::<Files>().cache.delete(account, id);
    if !is_gone {
        finish_deletions(app);
    }
    is_gone
}

/// Removes the copies that could not go when their files were deleted, also before a restart.
pub fn finish_deletions(app: &AppHandle) {
    let files = app.state::<Files>();
    let (cache, turn) = (files.cache(), files.finishing_deletions.clone());
    tauri::async_runtime::spawn(async move {
        let _turn = turn.lock().await;
        while !cache.remove_deleted() {
            tokio::time::sleep(DELETION_PAUSE).await;
        }
    });
}

/// Removes the files of an account that the user has left.
pub fn forget_account(app: &AppHandle, account: &str) {
    if !app.state::<Files>().cache.forget(account) {
        finish_deletions(app);
    }
}

/// Removes what is left of earlier accounts. Without the database and the list, nobody knows which
/// ones those are.
pub fn forget_unknown_accounts(app: &AppHandle) {
    let Ok(state) = app.state::<LocalStore>().state() else {
        return;
    };
    let Ok(list) = crate::accounts().read() else {
        return;
    };
    let logged_in = list.accounts.into_iter().filter(|known| known.is_logged_in);
    let mut known: Vec<_> = logged_in.map(|account| account.name).collect();
    known.extend(state.map(|state| state.account));
    if !app.state::<Files>().cache.forget_unknown(&known) {
        finish_deletions(app);
    }
}

/// Prepares to receive a file from the window, which only knows its content and not where it is.
/// `account` is the one whose issues the window shows.
#[tauri::command(async)]
pub fn begin_upload(
    store: State<LocalStore>,
    files: State<Files>,
    account: String,
    issue_id: String,
    name: String,
    mime_type: String,
) -> Result<u32, String> {
    store.read(&account, |_| Ok(()))?;
    let path = files.cache.unfinished().map_err(text)?;
    fs::File::create(&path).map_err(|error| text(FileError(error)))?;
    let mut uploads = files.uploads.lock().expect("no earlier upload panicked");
    uploads.latest_id += 1;
    let id = uploads.latest_id;
    uploads.waiting.insert(
        id,
        Upload {
            account,
            issue_id,
            name,
            mime_type,
            path,
        },
    );
    Ok(id)
}

/// Receives the next part of a file.
#[tauri::command(async)]
pub fn add_to_upload(files: State<Files>, request: Request) -> Result<(), String> {
    let id = request.headers().get(UPLOAD_HEADER);
    let id: Option<u32> = id.and_then(|id| id.to_str().ok()?.parse().ok());
    let InvokeBody::Raw(part) = request.body() else {
        return Err("The file arrived in an unknown format.".into());
    };
    let uploads = files.uploads.lock().expect("no earlier upload panicked");
    let upload = id.and_then(|id| uploads.waiting.get(&id));
    let path = upload.ok_or("This upload is over.")?.path.clone();
    drop(uploads);
    let file = OpenOptions::new().append(true).open(path);
    file.and_then(|mut file| file.write_all(part))
        .map_err(|error| text(FileError(error)))
}

/// Forgets a file that the window cannot hand over completely.
#[tauri::command(async)]
pub fn cancel_upload(files: State<Files>, id: u32) {
    let mut uploads = files.uploads.lock().expect("no earlier upload panicked");
    if let Some(upload) = uploads.waiting.remove(&id) {
        // The next start of the app removes what is left.
        let _ = fs::remove_file(upload.path);
    }
}

/// Only a definite failure rejects the command. Jira may already have an unconfirmed file.
#[derive(Debug, serde::Serialize)]
#[serde(tag = "result", rename_all = "camelCase")]
pub enum UploadOutcome {
    Attached,
    Unconfirmed { reason: String },
}

fn upload_outcome(result: Result<(), TransferError>) -> Result<UploadOutcome, String> {
    match result.inspect_err(|error| log::failed("Attaching a file", error)) {
        Ok(()) => Ok(UploadOutcome::Attached),
        Err(error @ TransferError::Unclear(_)) => Ok(UploadOutcome::Unconfirmed {
            reason: error.to_string(),
        }),
        Err(error) => Err(error.to_string()),
    }
}

/// Sends a complete file to Jira, only once. `on_progress` receives how many bytes are on their way.
#[tauri::command]
pub async fn finish_upload(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    files: State<'_, Files>,
    id: u32,
    on_progress: Channel<u64>,
) -> Result<UploadOutcome, String> {
    let upload = {
        let mut uploads = files.uploads.lock().expect("no earlier upload panicked");
        uploads.waiting.remove(&id)
    };
    let upload = upload.ok_or("This upload is over.")?;
    let result = send(&app, &store, &background, &upload, on_progress).await;
    // The window still has the file, in case the user tries again.
    let _ = fs::remove_file(&upload.path);
    result
}

async fn send(
    app: &AppHandle,
    store: &LocalStore,
    background: &Background,
    upload: &Upload,
    on_progress: Channel<u64>,
) -> Result<UploadOutcome, String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        let size = fs::metadata(&upload.path).map_err(text)?.len();
        for step in 0..10 {
            let _ = on_progress.send(size * step / 10);
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        let cache = app.state::<Files>().cache();
        let changed = store.write(&upload.account, |store| {
            demo::content::attach(store, &cache, &upload.issue_id, &upload.name, &upload.path)
        })?;
        sync::notify(app, &upload.account, changed);
        return Ok(UploadOutcome::Attached);
    }
    let login = background.login_for_account(store, &upload.account)?;
    // The window may be gone, and the upload goes on without it.
    let on_progress = move |sent| drop(on_progress.send(sent));
    let result = login
        .attach(
            &upload.issue_id,
            &upload.name,
            &upload.mime_type,
            &upload.path,
            on_progress,
        )
        .await;
    let outcome = upload_outcome(result)?;
    // If this fails, the next sync brings the file.
    let _ = load(app, store, &login, &upload.issue_id).await;
    Ok(outcome)
}

/// An attached picture, as far as texts can show it.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachedPicture {
    id: String,
    /// `None` when Jira does not tell how texts refer to it.
    media_id: Option<String>,
}

/// Finds an attachment of the issue by a name that no other one has. Returns `None` when Jira does
/// not have it.
#[tauri::command]
pub async fn find_attached_picture(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    issue_id: String,
    name: String,
) -> Result<Option<AttachedPicture>, String> {
    let find_saved = || {
        let attachments = attachments_of(&app, &account, &issue_id)?;
        Ok::<_, String>(attachments.into_iter().find(|known| known.name == name))
    };
    let mut found = find_saved()?;
    if !is_demo() && found.as_ref().is_none_or(|known| known.media_id.is_none()) {
        let login = background.login_for_account(&store, &account)?;
        if found.is_none() {
            if !login
                .has_attachment_named(&issue_id, &name)
                .await
                .map_err(text)?
            {
                return Ok(None);
            }
            load(&app, &store, &login, &issue_id).await?;
            // Otherwise, the file would be attached a second time.
            found = Some(find_saved()?.ok_or("Jira does not list the attached file yet.")?);
        }
        if let Some(attachment) = &mut found
            && attachment.media_id.is_none()
            && let Some(media_id) = login.media_id(&attachment.id).await.map_err(text)?
        {
            attachment.media_id = Some(media_id.clone());
            let learned = HashMap::from([(attachment.id.clone(), media_id)]);
            let changed = store.write(&account, |store| {
                store.save_media_ids(&account, &issue_id, &learned)
            })?;
            sync::notify(&app, &account, changed);
        }
    }
    Ok(found.map(|Attachment { id, media_id, .. }| AttachedPicture { id, media_id }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use fettle_core::{
        issue::Person,
        jira::JiraError,
        store::{Store, SyncState, Update},
    };
    use serde_json::json;

    #[test]
    fn a_download_that_ends_after_its_account_was_left_removes_only_its_files() {
        let folder = tempfile::tempdir().unwrap();
        let cache = Cache::new(folder.path().join("files"));
        let store = Store::open(&folder.path().join("test.db")).unwrap();
        let store = LocalStore::from(store);
        // The same user on two sites, which can use the same IDs.
        let [left, current] = ["me a.net", "me b.net"];
        let enter = |account: &str| {
            let state = SyncState {
                account: account.into(),
                site: "https://demo.atlassian.net".into(),
                user: Person {
                    id: "me".into(),
                    name: "Me".into(),
                    picture: None,
                },
                synced: Default::default(),
                fully_synced: Default::default(),
            };
            let update = Update {
                issues: Vec::new(),
                mine: Vec::new(),
                in_sprint: Vec::new(),
                state,
            };
            store.own(account, |store, _| store.apply(&update)).unwrap();
        };
        let keep = |account| {
            let file = cache.unfinished().unwrap();
            fs::write(&file, "tea").unwrap();
            let kept = cache.keep(&file, account, "1", Size::Full, "tea.txt");
            kept.unwrap()
        };
        let other = keep(current);

        enter(left);
        let kept = unless_left(&cache, &store, left, || Ok(keep(left))).unwrap();
        assert!(kept.exists());

        let leaving = unless_left(&cache, &store, left, || {
            enter(current);
            Ok(keep(left))
        });
        assert_eq!(leaving, Err(text(StoreError::OtherAccount)));
        assert!(!kept.exists());
        // It does not even make space for itself.
        let late = unless_left(&cache, &store, left, || panic!("nothing is kept"));
        assert_eq!(late, Err(text(StoreError::OtherAccount)));
        assert_eq!(cache.find(current, "1", Size::Full), Some(other));
    }

    #[test]
    fn keeps_an_unclear_upload_distinct_from_a_refusal_in_the_window() {
        let error = TransferError::Unclear(JiraError::RequestFailed {
            status: 500,
            message: "Internal server error".into(),
        });
        let reason = error.to_string();
        let outcome = upload_outcome(Err(error)).unwrap();
        assert_eq!(
            json!(outcome),
            json!({ "result": "unconfirmed", "reason": reason })
        );

        let refusal = TransferError::Jira(JiraError::AttachmentsOff);
        let message = refusal.to_string();
        assert_eq!(upload_outcome(Err(refusal)).unwrap_err(), message);
        assert_eq!(
            json!(upload_outcome(Ok(())).unwrap()),
            json!({ "result": "attached" })
        );
    }
}
