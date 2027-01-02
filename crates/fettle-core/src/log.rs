//! A small log of what Fettle does, for when something goes wrong.
//!
//! People publish it when they report a problem. It therefore takes only what cannot say anything
//! about them, their Jira or their computer: texts from this code, numbers, and paths without what
//! is variable in them. The text of an error can quote anything, so only its `Cause` gets here.
//!
//! The log never gets in the way: a thread of its own writes it, and what cannot be written is lost.

use std::{
    error::Error,
    fmt::{self, Display, Write as _},
    fs::{self, OpenOptions},
    io::{self, Write as _},
    iter, panic,
    path::{Path, PathBuf},
    sync::{
        OnceLock,
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    thread,
    time::Duration,
};

use jiff::Timestamp;
use reqwest::{Method, Url};

use crate::{
    credentials::CredentialsError,
    files::FileError,
    jira::{
        JiraError,
        files::{DeletionError, TransferError},
    },
    store::StoreError,
    sync::SyncError,
};

/// Of one file, in bytes. There are two: the current one and the one before.
const MOST_BYTES: u64 = 500_000;
/// More lines at once are lost. All of them together fit into one file.
const MOST_WAITING: usize = 500;
/// How long a panic or a report waits for the disk.
const PATIENCE: Duration = Duration::from_millis(500);
/// An issue on GitHub has space for 65,536 characters, and the user wants to write something too.
const LONGEST_REPORT: usize = 40_000;
/// Of these, for lines that are not about a problem. Older problems matter more than those.
const MOST_ORDINARY: usize = 20_000;
const PROBLEM: &str = "!";

/// Every part of an address that the log may contain. A key, an ID or a name is none of them.
const KNOWN_PARTS: &str = "rest api agile servicedeskapi greenhopper secure \
    QuickEditIssue!default.jspa allData.json assignable attachment attachments autocompletedata \
    board bulkfetch changelog comment configuration content createmeta favourite field filter \
    groups issue issueLink issueLinkType issuetypes jql label list meta mypermissions myself picker priority \
    project remotelink removeAndSwap request search serverInfo sprint statuses suggestions thumbnail \
    transitions unresolvedIssueCount user version viewissue watchers work xboard";

static WRITER: OnceLock<SyncSender<Message>> = OnceLock::new();

enum Message {
    Line(String),
    /// Wants to know when everything before it is written, or why that failed.
    Flush(SyncSender<Option<Cause>>),
}

/// Why something failed, without the words of the error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cause {
    kind: &'static str,
    /// From Jira, the database or the system.
    code: Option<i64>,
    io: Option<io::ErrorKind>,
}

/// The system that Fettle runs on.
pub struct System {
    pub name: &'static str,
    pub version: [u32; 3],
}

/// A place in a file.
pub struct Place<'a> {
    /// It has to be one that belongs to Fettle.
    pub file: &'a str,
    pub line: u32,
    pub column: u32,
}

/// Begins to write to this file, also where panics come from. Until then, and in the command-line program, nothing is logged.
pub fn start(path: PathBuf) {
    let (sender, messages) = sync_channel(MOST_WAITING);
    let writer = thread::Builder::new().name("log".into());
    let is_running = writer.spawn(move || write_all(&path, &messages)).is_ok();
    if is_running && WRITER.set(sender).is_ok() {
        note_panics();
    }
}

fn write_all(path: &Path, messages: &Receiver<Message>) {
    let mut failure = None;
    while let Ok(first) = messages.recv() {
        let mut lines = String::new();
        let mut waiting = Vec::new();
        for message in iter::once(first).chain(messages.try_iter().take(MOST_WAITING)) {
            match message {
                Message::Line(line) => lines.push_str(&line),
                Message::Flush(done) => waiting.push(done),
            }
        }
        if !lines.is_empty() {
            failure = append(path, &lines).err().map(|error| (&error).into());
        }
        for done in waiting {
            let _ = done.send(failure);
        }
    }
}

/// Opens the file every time, so that nobody has to restart Fettle after moving or unlocking it.
fn append(path: &Path, lines: &str) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    if fs::metadata(path).is_ok_and(|file| file.len() + lines.len() as u64 > MOST_BYTES) {
        fs::rename(path, previous(path))?;
    }
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(lines.as_bytes())
}

fn previous(path: &Path) -> PathBuf {
    path.with_extension("old.log")
}

/// Waits until everything so far is written, but not for long.
fn flush() -> Option<Cause> {
    let (done, result) = sync_channel(1);
    WRITER.get()?.try_send(Message::Flush(done)).ok()?;
    result.recv_timeout(PATIENCE).ok()?
}

fn write(is_problem: bool, text: &str) {
    let Some(writer) = WRITER.get() else {
        return;
    };
    let mark = if is_problem { PROBLEM } else { " " };
    let line = format!("{:.3} {mark} {text}\n", Timestamp::now());
    // The user must not wait for a slow disk.
    let _ = writer.try_send(Message::Line(line));
}

/// Something that happens in the normal course.
pub fn note(what: &'static str) {
    write(false, what);
}

pub fn started(system: &System) {
    let version = env!("CARGO_PKG_VERSION");
    write(false, &format!("Fettle {version} started on {system}"));
}

/// Something that takes a while.
pub fn ended(what: &'static str, duration: Duration, failure: Option<impl Into<Cause>>) {
    let duration = duration.as_millis();
    match failure.map(Into::into) {
        None => write(false, &format!("{what} finished after {duration} ms")),
        Some(cause) => write(
            cause.is_problem(),
            &format!("{what} failed after {duration} ms: {cause}"),
        ),
    }
}

pub fn failed(what: &'static str, cause: impl Into<Cause>) {
    let cause = cause.into();
    write(cause.is_problem(), &format!("{what} failed: {cause}"));
}

/// A request. `address` is `None` for files whose address comes from Jira, because it can say
/// anything.
pub(crate) fn answered(
    method: &Method,
    address: Option<&Url>,
    duration: Duration,
    result: Result<u16, Cause>,
) {
    let path = address.map_or("(a file)".into(), pattern);
    let duration = duration.as_millis();
    let (is_problem, result) = match result {
        // Fettle often asks for something that can be gone.
        Ok(status) => (status >= 400 && status != 404, status.to_string()),
        Err(cause) => (cause.is_problem(), format!("failed: {cause}")),
    };
    write(
        is_problem,
        &format!("{method} {path} {result} ({duration} ms)"),
    );
}

/// An answer that did not arrive completely or that Fettle does not understand.
pub(crate) fn unreadable(address: &Url, cause: impl Into<Cause>) {
    let cause = cause.into();
    let path = pattern(address);
    write(
        cause.is_problem(),
        &format!("The answer of {path} could not be read: {cause}"),
    );
}

fn pattern(address: &Url) -> String {
    let parts = address.path_segments();
    parts
        .into_iter()
        .flatten()
        .enumerate()
        .fold(String::new(), |mut path, (index, part)| {
            // Anywhere else, a number is an ID.
            let is_version = index == 2 && matches!(part, "3" | "1.0");
            let is_known = is_version || KNOWN_PARTS.split_whitespace().any(|known| known == part);
            path.push('/');
            path.push_str(if is_known { part } else { "*" });
            path
        })
}

/// An error in the window. `react` is the number of one that comes from React.
pub fn window_failed(
    part: &'static str,
    error: &'static str,
    react: Option<u32>,
    places: &[Place<'_>],
) {
    let mut text = format!("{part} failed: {error}");
    if let Some(number) = react {
        let _ = write!(text, ", React error {number}");
    }
    for Place { file, line, column } in places {
        let _ = write!(text, ", {file}:{line}:{column}");
    }
    write(true, &text);
}

fn note_panics() {
    let show = panic::take_hook();
    panic::set_hook(Box::new(move |panic| {
        if let Some(place) = panic.location() {
            let file = source_file(place.file());
            let (line, column) = (place.line(), place.column());
            write(true, &format!("Panic at {file}:{line}:{column}"));
            // Fettle may be about to close.
            flush();
        }
        show(panic);
    }));
}

/// The path of other libraries begins with the home folder of whoever has built Fettle.
fn source_file(path: &str) -> String {
    let path = path.replace('\\', "/");
    if let Some((_, registry)) = path.split_once("/registry/src/")
        && let Some((_, file)) = registry.split_once('/')
    {
        return file.to_owned();
    }
    if let Some(rust) = path.strip_prefix("/rustc/")
        && let Some((_, file)) = rust.split_once('/')
    {
        return file.to_owned();
    }
    let is_ours = ["crates/", "src-tauri/"]
        .iter()
        .any(|folder| path.starts_with(folder));
    if is_ours {
        path
    } else {
        "(another library)".into()
    }
}

/// The latest part of the log that starts with this file, for a report.
pub fn report(path: &Path) -> String {
    let failure = flush();
    let read = |path: &Path| {
        let bytes = fs::read(path).unwrap_or_default();
        String::from_utf8_lossy(&bytes).into_owned()
    };
    let mut report = latest(&(read(&previous(path)) + &read(path)));
    if let Some(cause) = failure {
        let _ = writeln!(report, "The log could not be written: {cause}");
    }
    report
}

/// The latest lines, and before them only problems.
fn latest(log: &str) -> String {
    let mut length = 0;
    let mut has_gap = false;
    let mut lines = Vec::new();
    for line in log.lines().rev() {
        let is_problem = line.split(' ').nth(1) == Some(PROBLEM);
        let end = length + line.len() + 1;
        if end > LONGEST_REPORT {
            break;
        }
        if !is_problem && (has_gap || end > MOST_ORDINARY) {
            has_gap = true;
            continue;
        }
        length = end;
        lines.push(line);
    }
    lines.iter().rev().fold(String::new(), |mut text, line| {
        text.push_str(line);
        text.push('\n');
        text
    })
}

impl Cause {
    const fn new(kind: &'static str) -> Self {
        Self {
            kind,
            code: None,
            io: None,
        }
    }

    fn with_code(kind: &'static str, code: impl Into<i64>) -> Self {
        Self {
            code: Some(code.into()),
            ..Self::new(kind)
        }
    }

    /// Without a connection or a login, or right after a switch, nothing is wrong with Fettle, and it would hide the rest.
    fn is_problem(self) -> bool {
        !matches!(
            self.kind,
            NO_CONNECTION | TIMEOUT | NOT_LOGGED_IN | OTHER_ACCOUNT
        )
    }
}

const NO_CONNECTION: &str = "no connection";
const TIMEOUT: &str = "timeout";
const NOT_LOGGED_IN: &str = "not logged in";
const OTHER_ACCOUNT: &str = "another account";

impl Display for Cause {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.kind)?;
        if let Some(io) = self.io {
            write!(f, ", {io:?}")?;
        }
        if let Some(code) = self.code {
            write!(f, ", code {code}")?;
        }
        Ok(())
    }
}

impl Display for System {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let [major, minor, patch] = self.version;
        let name = self.name;
        write!(
            f,
            "{name} {major}.{minor}.{patch}, {}",
            std::env::consts::ARCH
        )
    }
}

impl From<&io::Error> for Cause {
    fn from(error: &io::Error) -> Self {
        Self {
            kind: "file or system",
            code: error.raw_os_error().map(Into::into),
            io: Some(error.kind()),
        }
    }
}

impl From<&reqwest::Error> for Cause {
    fn from(error: &reqwest::Error) -> Self {
        if error.is_timeout() {
            return Self::new(TIMEOUT);
        }
        // Tells an unknown address from a refused connection or a certificate that is not valid.
        let mut io: Option<&io::Error> = None;
        let mut source = error.source();
        while let Some(error) = source {
            io = error.downcast_ref().or(io);
            source = error.source();
        }
        Self {
            kind: NO_CONNECTION,
            ..io.map_or(Self::new(NO_CONNECTION), Into::into)
        }
    }
}

impl From<&serde_json::Error> for Cause {
    fn from(error: &serde_json::Error) -> Self {
        Self::new(match error.classify() {
            serde_json::error::Category::Data => "unexpected data",
            _ => "no valid JSON",
        })
    }
}

impl From<&JiraError> for Cause {
    fn from(error: &JiraError) -> Self {
        match error {
            JiraError::InvalidSite(_) => Self::new("no Jira site"),
            JiraError::LoginRejected => Self::new("login rejected"),
            JiraError::SiteNotFound(_) => Self::new("site not found"),
            JiraError::RateLimited { .. } => Self::new("too many requests"),
            JiraError::IssueLimited { .. } => Self::new("too many changes of an issue"),
            JiraError::RequestFailed { status, .. } => Self::with_code("refused by Jira", *status),
            JiraError::Unreachable { source, .. } => source.into(),
            // Also when Jira itself says so.
            JiraError::TimedOut(_) => Self::new(TIMEOUT),
            JiraError::FilterGone => Self::new("filter gone"),
            JiraError::InvalidQuery(_) => Self::new("invalid query"),
            JiraError::IncompleteResults => Self::new("incomplete list"),
            JiraError::Unconfirmed => Self::new("change not confirmed"),
            JiraError::AttachmentsOff => Self::new("attachments turned off"),
            JiraError::FileTooBig { .. } => Self::new("file too big"),
            JiraError::NoSafeAddress => Self::new("no safe address"),
            JiraError::UnexpectedResponse(error) => error.into(),
        }
    }
}

impl From<&StoreError> for Cause {
    fn from(error: &StoreError) -> Self {
        match error {
            StoreError::Folder(error) | StoreError::Copy(error) | StoreError::List(error) => {
                error.into()
            }
            StoreError::Database(error) => match error.sqlite_error() {
                Some(error) => Self::with_code("database", error.extended_code.get()),
                None => Self::new("unexpected value in the database"),
            },
            StoreError::TooNew => Self::new("database of a newer version"),
            StoreError::UnknownIssue => Self::new("issue not saved"),
            #[cfg(debug_assertions)]
            StoreError::DemoFileTooLarge => Self::new("file too big"),
            StoreError::UnknownView => Self::new("filter gone"),
            StoreError::UnknownProject => Self::new("project gone"),
            StoreError::AlreadyCreating => Self::new("another new issue is waiting"),
            StoreError::TextWaiting => Self::new("another text is waiting"),
            StoreError::NoFlag => Self::new("no option for a flag"),
            StoreError::NoAccount => Self::new(NOT_LOGGED_IN),
            StoreError::OtherAccount => Self::new(OTHER_ACCOUNT),
            StoreError::UnknownAccount => Self::new("account not in the list"),
            StoreError::TakenDatabase => Self::new("database of another account"),
        }
    }
}

impl From<&CredentialsError> for Cause {
    fn from(error: &CredentialsError) -> Self {
        match error {
            CredentialsError::NotLoggedIn => Self::new(NOT_LOGGED_IN),
            CredentialsError::Keychain(error) => Self {
                code: crate::credentials::error_code(error),
                ..Self::new("saved login not readable")
            },
            CredentialsError::TooLong => Self::new("login too long to save"),
            CredentialsError::Lock(error) => error.into(),
            CredentialsError::Accounts(error) => error.into(),
            CredentialsError::Damaged => Self::new("saved login damaged"),
            CredentialsError::IncompleteEnvironment => Self::new("incomplete environment"),
        }
    }
}

impl From<&SyncError> for Cause {
    fn from(error: &SyncError) -> Self {
        match error {
            SyncError::LoginChanged => Self::new("login changed"),
            SyncError::Credentials(error) => error.into(),
            SyncError::Jira(error) => error.into(),
            SyncError::Store(error) => error.into(),
        }
    }
}

impl From<&FileError> for Cause {
    fn from(FileError(error): &FileError) -> Self {
        error.into()
    }
}

impl From<&TransferError> for Cause {
    fn from(error: &TransferError) -> Self {
        match error {
            TransferError::Jira(error) | TransferError::Unclear(error) => error.into(),
            TransferError::File(error) => error.into(),
        }
    }
}

impl From<&DeletionError> for Cause {
    fn from(error: &DeletionError) -> Self {
        match error {
            DeletionError::Refused(error)
            | DeletionError::Unclear(error)
            | DeletionError::IssueHidden(error) => error.into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_known_parts_of_an_address() {
        let pattern = |address: &str| pattern(&address.parse().unwrap());
        assert_eq!(
            pattern("https://secret.atlassian.net/rest/api/3/issue/TEA-1/comment/7?jql=secret#x"),
            "/rest/api/3/issue/*/comment/*"
        );
        assert_eq!(
            pattern("https://secret.atlassian.net/rest/agile/1.0/board/3"),
            "/rest/agile/1.0/board/*"
        );
        assert_eq!(pattern("https://me:secret@example.com/a%20b/é"), "/*/*");
    }

    #[test]
    fn names_a_source_file_without_the_folder_of_whoever_has_built_it() {
        assert_eq!(source_file(file!()), "crates/fettle-core/src/log.rs");
        for (path, expected) in [
            (r"src-tauri\src\sync.rs", "src-tauri/src/sync.rs"),
            (
                "/Users/me/.cargo/registry/src/index.crates.io-1/tokio-1.0.0/src/lib.rs",
                "tokio-1.0.0/src/lib.rs",
            ),
            (
                "/rustc/0123abcd/library/core/src/option.rs",
                "library/core/src/option.rs",
            ),
            ("/Users/me/tea/src/lib.rs", "(another library)"),
            (r"C:\Users\me\tea\src\lib.rs", "(another library)"),
            ("../tea/src/lib.rs", "(another library)"),
        ] {
            assert_eq!(source_file(path), expected);
        }
    }

    #[test]
    fn stays_small() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("new folder").join("fettle.log");
        let lines = "a line\n".repeat(20_000);
        for _ in 0..10 {
            append(&path, &lines).unwrap();
        }
        let sizes = [path.clone(), previous(&path)].map(|path| fs::metadata(path).unwrap().len());
        assert!(sizes.iter().all(|size| (1..=MOST_BYTES).contains(size)));
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 2);
    }

    #[test]
    fn a_report_prefers_older_problems_to_older_routine() {
        let problem = "2026-12-01T10:00:00.000Z ! A sync failed\n";
        let routine = "2026-12-01T10:00:00.000Z   A sync finished!\n";
        let log = problem.to_owned() + &routine.repeat(2_000);
        let report = latest(&log);
        assert!(report.starts_with(&(problem.to_owned() + routine)));
        assert!((MOST_ORDINARY..MOST_ORDINARY + 100).contains(&report.len()));
        // What the user copies still fits into an issue.
        assert!(latest(&problem.repeat(2_000)).len() <= LONGEST_REPORT);
        assert_eq!(latest(problem), problem);
        assert_eq!(latest(""), "");
    }
}
