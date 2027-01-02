//! Files of attachments on this Mac. They come from other people, so neither their names nor
//! what is in them can be trusted.

use std::{
    fs::{self, File, FileTimes},
    hash::{DefaultHasher, Hash, Hasher},
    io::{self, Read},
    path::{Path, PathBuf},
    process,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
    time::SystemTime,
};

#[cfg_attr(target_os = "macos", path = "files/mac.rs")]
#[cfg_attr(windows, path = "files/windows.rs")]
#[cfg_attr(target_os = "linux", path = "files/linux.rs")]
mod system;

use encoding_rs::{Encoding, WINDOWS_1252};
use serde::Serialize;

use crate::app;
use system::{is_running, quarantine, replace};

/// What Fettle keeps before it removes the files that nobody has looked at for the longest time.
pub(crate) const MOST_BYTES: u64 = 500_000_000;
/// In bytes. The file system of macOS allows 255, and a copy may need a number. Many Windows programs
/// cannot open a file whose whole path has more than 260 characters.
const LONGEST_NAME: usize = if cfg!(windows) { 100 } else { 200 };
/// Files that are still on their way.
const UNFINISHED: &str = "unfinished";
/// Complete files that only need to last until the app closes.
const OVERSIZED: &str = "oversized";
/// Marks a folder whose file must not be shown any more, until it can be removed.
const DELETED: &str = ".deleted";

/// More text would slow the window down, in bytes.
const LONGEST_TEXT: u64 = 5_000_000;
/// How every PDF file starts.
const PDF: &[u8] = b"%PDF-";
/// Of a PDF, which has to fit into memory.
const LARGEST_PDF: u64 = 50_000_000;

/// Images that the window can show. SVG is not one of them, because it can contain scripts.
const IMAGES: [(&str, &[&str]); 7] = [
    ("image/png", &["png"]),
    ("image/jpeg", &["jpg", "jpeg"]),
    ("image/gif", &["gif"]),
    ("image/webp", &["webp"]),
    ("image/bmp", &["bmp"]),
    ("image/avif", &["avif"]),
    ("image/heic", &["heic"]),
];

/// Types that are only looked at when they are opened. Everything else could be a program, a script
/// or a setting, and new kinds of those appear with every version of macOS and Windows.
const HARMLESS: &str = "pdf txt md csv tsv log json yaml yml \
    doc docx xls xlsx ppt pptx rtf odt ods odp pages numbers key \
    png jpg jpeg gif webp bmp avif heic tif tiff \
    mp3 m4a wav aac flac mp4 m4v mov eml ics vcf";

#[derive(Debug, thiserror::Error)]
#[error("The file could not be saved on {computer}: {0}", computer = app::COMPUTER)]
pub struct FileError(#[from] pub io::Error);

/// Of an image. Other files only have the full one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Size {
    Full,
    /// Enough for a list.
    Small,
}

/// The files that Fettle has downloaded: `<account>/<ID of the attachment>/<name>`. A file with the
/// same ID never changes in Jira.
#[derive(Clone)]
pub struct Cache {
    folder: PathBuf,
    /// The account and ID of everything that was deleted since the start, in this order.
    deleted: Arc<Mutex<Vec<(String, String)>>>,
}

impl Cache {
    pub fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            deleted: Arc::default(),
        }
    }

    /// Finds the file and notes that it is still needed.
    pub fn find(&self, account: &str, id: &str, size: Size) -> Option<PathBuf> {
        let place = self.place(account, id, size);
        if place.join(DELETED).exists() {
            return None;
        }
        let path = first_file(&place)?;
        // Without the note, the file is only removed a little earlier.
        let _ = set_modified(&path, SystemTime::now());
        Some(path)
    }

    /// A new place for a file that is on its way.
    pub fn unfinished(&self) -> Result<PathBuf, FileError> {
        static COUNT: AtomicU64 = AtomicU64::new(0);
        let folder = self.folder.join(UNFINISHED).join(process::id().to_string());
        fs::create_dir_all(&folder)?;
        let number = COUNT.fetch_add(1, Ordering::Relaxed);
        Ok(folder.join(number.to_string()))
    }

    /// Another instance can still be writing to its own folder, even between upload chunks.
    pub fn remove_unfinished(&self) {
        let entries = fs::read_dir(self.folder.join(UNFINISHED));
        for entry in entries.into_iter().flatten().flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            // Older versions saved individual files named <pid>-<number>.
            let (owner, legacy) = match name.split_once('-') {
                Some((pid, number)) if number.parse::<u64>().is_ok() => (pid, true),
                Some(_) => continue,
                None => (name.as_str(), false),
            };
            if owner.parse().is_ok_and(|pid| !is_running(pid)) {
                if legacy {
                    let _ = fs::remove_file(entry.path());
                } else if remove_accounts(folders(&entry.path().join(OVERSIZED))) {
                    let _ = fs::remove_dir_all(entry.path());
                }
            }
        }
    }

    /// Keeps a file from `unfinished` that is complete now, and makes space for it.
    pub fn keep(
        &self,
        unfinished: &Path,
        account: &str,
        id: &str,
        size: Size,
        name: &str,
    ) -> Result<PathBuf, FileError> {
        self.keep_within(MOST_BYTES, unfinished, account, id, size, name)
    }

    fn keep_within(
        &self,
        most_bytes: u64,
        unfinished: &Path,
        account: &str,
        id: &str,
        size: Size,
        name: &str,
    ) -> Result<PathBuf, FileError> {
        quarantine(unfinished)?;
        // Changes in another app would look saved, but never reach Jira.
        let mut permissions = fs::metadata(unfinished)?.permissions();
        permissions.set_readonly(true);
        fs::set_permissions(unfinished, permissions)?;
        // The Finder or another app may still need the path after the command returns.
        let oversized = fs::metadata(unfinished)?.len() > most_bytes;
        let place = if oversized {
            Self::new(unfinished.with_file_name(OVERSIZED)).place(account, id, size)
        } else {
            self.place(account, id, size)
        };
        fs::create_dir_all(&place)?;
        let path = place.join(safe_name(name));
        replace(unfinished, &path)?;
        // Jira still has the file, although Fettle could not be sure.
        let _ = fs::remove_file(place.join(DELETED));
        if !oversized {
            self.make_space(most_bytes, &path);
        }
        Ok(path)
    }

    /// Removes every copy of an attachment. Returns `false` when Windows keeps one because another
    /// app has it open. Nothing finds that one any more, and `remove_deleted` tries again.
    pub fn delete(&self, account: &str, id: &str) -> bool {
        // Until the end, so that no download makes space here before everything has its mark.
        let mut deleted = self.deletions_so_far();
        deleted.push((account.to_owned(), id.to_owned()));
        let oversized = self
            .temporary_accounts()
            .filter(|folder| folder.ends_with(folder_name(account)))
            .map(|folder| folder.join(folder_name(id)));
        let places = [Size::Full, Size::Small].map(|size| self.place(account, id, size));
        let left = places.into_iter().chain(oversized);
        left.filter(|place| !remove_place(place)).count() == 0
    }

    /// How often the attachment was deleted since the start.
    pub fn deletions(&self, account: &str, id: &str) -> usize {
        count(&self.deletions_so_far(), account, id)
    }

    /// Keeps a download, unless the attachment was deleted since there were this many `deletions`.
    /// `delete` waits for it and then removes the file as well.
    pub fn unless_deleted<T>(
        &self,
        deletions: usize,
        account: &str,
        id: &str,
        keep: impl FnOnce() -> T,
    ) -> Option<T> {
        let deleted = self.deletions_so_far();
        (count(&deleted, account, id) == deletions).then(keep)
    }

    fn deletions_so_far(&self) -> MutexGuard<'_, Vec<(String, String)>> {
        self.deleted.lock().expect("no earlier deletion panicked")
    }

    /// Removes what was still open when it was deleted, also before a restart. Returns whether
    /// everything is gone.
    pub fn remove_deleted(&self) -> bool {
        // A download that brings a file back removes its mark.
        let _no_downloads = self.deletions_so_far();
        let places = self.accounts().chain(self.temporary_accounts());
        let places = places.flat_map(|account| folders(&account));
        let deleted = places.filter(|place| place.join(DELETED).exists());
        deleted.filter(|place| !remove_place(place)).count() == 0
    }

    /// Removes the files of an account that the user has left. Returns `false` when Windows keeps one,
    /// which `remove_deleted` and `forget_unknown` try again.
    pub fn forget(&self, account: &str) -> bool {
        let name = folder_name(account);
        let accounts = self.accounts().chain(self.temporary_accounts());
        remove_accounts(accounts.filter(|folder| folder.ends_with(&name)))
    }

    /// Removes the files of all accounts but the known ones, in case `forget` could not finish or
    /// never ran. Returns the same as `forget`.
    pub fn forget_unknown(&self, known: &[String]) -> bool {
        let known: Vec<_> = known.iter().map(|account| folder_name(account)).collect();
        let accounts = self.accounts().chain(self.temporary_accounts());
        let is_known = |folder: &PathBuf| known.iter().any(|name| folder.ends_with(name));
        remove_accounts(accounts.filter(|folder| !is_known(folder)))
    }

    fn accounts(&self) -> impl Iterator<Item = PathBuf> {
        folders(&self.folder)
            .into_iter()
            .filter(|path| !path.ends_with(UNFINISHED))
    }

    /// The folders with oversized files.
    fn temporary_accounts(&self) -> impl Iterator<Item = PathBuf> {
        folders(&self.folder.join(UNFINISHED))
            .into_iter()
            .flat_map(|process| folders(&process.join(OVERSIZED)))
    }

    fn place(&self, account: &str, id: &str, size: Size) -> PathBuf {
        let mut name = folder_name(id);
        if size == Size::Small {
            name.push_str("-small");
        }
        self.folder.join(folder_name(account)).join(name)
    }

    /// Removes the files that were not needed for the longest time. Other downloads can do the same
    /// right now, so everything it looks at may be gone. What it cannot remove stays until the next
    /// download.
    fn make_space(&self, most_bytes: u64, newest: &Path) {
        let mut files = Vec::new();
        for place in self.accounts().flat_map(|account| folders(&account)) {
            if let Some(path) = first_file(&place)
                && let Ok(about) = fs::metadata(&path)
                && let Ok(needed) = about.modified()
            {
                files.push((needed, about.len(), path, place));
            }
        }
        let mut bytes: u64 = files.iter().map(|(_, size, ..)| size).sum();
        files.sort();
        for (_, size, path, place) in files {
            if bytes <= most_bytes {
                break;
            }
            if newest.starts_with(&place) {
                continue;
            }
            // The file first: if Windows keeps it, its folder must not lose the mark of `delete`.
            match fs::remove_file(path).and_then(|()| fs::remove_dir_all(place)) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => {}
                _ => bytes -= size,
            }
        }
    }
}

fn count(deleted: &[(String, String)], account: &str, id: &str) -> usize {
    let is_same = |(of, other): &&(String, String)| of == account && other == id;
    deleted.iter().filter(is_same).count()
}

/// Removes the folders of accounts. Returns whether nothing is left.
fn remove_accounts(accounts: impl IntoIterator<Item = PathBuf>) -> bool {
    let left = accounts.into_iter().filter(|account| {
        let places = folders(account).into_iter();
        places.filter(|place| !remove_place(place)).count() > 0
            || fs::remove_dir_all(account).is_err()
    });
    left.count() == 0
}

/// Returns whether nothing is left. The mark goes last, because the next start needs it otherwise.
fn remove_place(place: &Path) -> bool {
    if !place.exists() {
        return true;
    }
    let _ = File::create(place.join(DELETED));
    let entries = fs::read_dir(place).into_iter().flatten().flatten();
    let files = entries.filter(|entry| entry.file_name() != DELETED);
    let left = files.filter(|file| fs::remove_file(file.path()).is_err());
    left.count() == 0 && fs::remove_dir_all(place).is_ok()
}

/// Also of a file that is read-only.
fn set_modified(path: &Path, time: SystemTime) -> io::Result<()> {
    fs::set_times(path, FileTimes::new().set_modified(time))
}

/// Empty when there is no such folder.
fn folders(folder: &Path) -> Vec<PathBuf> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    entries
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .collect()
}

/// Without the hidden files that the Finder adds.
fn first_file(folder: &Path) -> Option<PathBuf> {
    let mut entries = fs::read_dir(folder).ok()?.flatten();
    let entry = entries.find(|entry| !entry.file_name().as_encoded_bytes().starts_with(b"."))?;
    Some(entry.path())
}

/// Stands for the picture of a person in the cache.
pub fn picture_id(address: &str) -> String {
    let mut hasher = DefaultHasher::new();
    address.hash(&mut hasher);
    format!("picture-{:x}", hasher.finish())
}

/// Also keeps an ID from pointing to another folder.
fn folder_name(id: &str) -> String {
    let is_kept = |letter: char| letter.is_ascii_alphanumeric() || letter == '-';
    id.replace(|letter| !is_kept(letter), "_")
}

/// A name that stays in its folder, is visible and shows its real ending.
pub fn safe_name(name: &str) -> String {
    let is_kept = |letter: char| {
        // These change the direction of the text, so that "exe.pdf" can be "fdp.exe".
        let turns_text = matches!(
            letter,
            '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
        );
        let is_reserved = matches!(letter, '/' | '\\' | ':')
            || cfg!(windows) && matches!(letter, '<' | '>' | '"' | '|' | '?' | '*');
        !letter.is_control() && !turns_text && !is_reserved
    };
    let name = name.replace(|letter| !is_kept(letter), "_");
    let is_edge = |letter: char| letter == '.' || letter.is_whitespace();
    let name = name.trim_matches(is_edge);
    if name.is_empty() {
        return "file".into();
    }
    let (start, ending) = split_ending(name);
    // Windows drops what `is_edge` finds at the end, and would then mark another file as downloaded.
    let start = shorten(start, LONGEST_NAME - ending.len());
    let start = if ending.is_empty() {
        start.trim_end_matches(is_edge)
    } else {
        start
    };
    let mark = if is_device(start) { "_" } else { "" };
    format!("{mark}{start}{ending}")
}

/// Whether Windows would open a device instead of a file. The ending does not matter to it.
fn is_device(name: &str) -> bool {
    let start = name.split('.').next().unwrap_or_default().trim_end();
    let start = start.to_ascii_uppercase();
    let numbered = start
        .strip_prefix("COM")
        .or_else(|| start.strip_prefix("LPT"));
    let is_port = |number: &str| {
        let mut letters = number.chars();
        matches!(letters.next(), Some('1'..='9' | '¹' | '²' | '³')) && letters.next().is_none()
    };
    cfg!(windows)
        && (matches!(
            &*start,
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || numbered.is_some_and(is_port))
}

/// The ending includes its dot. A very long one is not an ending.
fn split_ending(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(dot) if dot > 0 && name.len() - dot <= 20 => name.split_at(dot),
        _ => (name, ""),
    }
}

fn shorten(text: &str, most_bytes: usize) -> &str {
    let mut end = most_bytes.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// Whether opening the file only shows it.
pub fn is_harmless(path: &Path) -> bool {
    let ending = path.extension().and_then(|ending| ending.to_str());
    ending.is_some_and(|ending| {
        let ending = ending.to_ascii_lowercase();
        HARMLESS.split_whitespace().any(|known| known == ending)
    })
}

/// Whether an attachment is an image that the window can show, as far as Jira knows.
pub(crate) fn is_image(mime_type: &str, name: &str) -> bool {
    if mime_type.ends_with("/octet-stream") || mime_type.is_empty() {
        let (_, ending) = split_ending(name);
        let ending = ending.trim_start_matches('.').to_ascii_lowercase();
        return IMAGES
            .iter()
            .any(|(_, endings)| endings.contains(&ending.as_str()));
    }
    IMAGES.iter().any(|(image, _)| *image == mime_type)
}

/// The type of an image that the window can show, by what is in the file.
pub fn image_type(bytes: &[u8]) -> Option<&'static str> {
    let kind = bytes.get(4..12).unwrap_or_default();
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', ..] if bytes.get(8..12) == Some(b"WEBP") => Some("image/webp"),
        [b'B', b'M', ..] => Some("image/bmp"),
        _ if kind == b"ftypavif" => Some("image/avif"),
        _ if [b"ftypheic", b"ftypheix", b"ftypmif1"]
            .iter()
            .any(|heic| kind == *heic) =>
        {
            Some("image/heic")
        }
        _ => None,
    }
}

/// How the window can show a file that is not an image.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Preview {
    Pdf,
    Text { text: String },
    TooLarge,
    Unknown,
}

/// Whether a file with this name is too large for a preview, which saves downloading it.
pub fn is_too_large(name: &str, size: u64) -> bool {
    let (_, ending) = split_ending(name);
    let is_pdf = ending.eq_ignore_ascii_case(".pdf");
    size > if is_pdf { LARGEST_PDF } else { LONGEST_TEXT }
}

/// Decides by what is in the file, because its name can be wrong.
pub fn preview(path: &Path) -> Result<Preview, FileError> {
    let mut file = File::open(path)?;
    let mut bytes = Vec::new();
    file.by_ref()
        .take(PDF.len() as u64)
        .read_to_end(&mut bytes)?;
    if is_pdf(&bytes) {
        return Ok(Preview::Pdf);
    }
    if file.metadata()?.len() > LONGEST_TEXT {
        return Ok(Preview::TooLarge);
    }
    file.read_to_end(&mut bytes)?;
    Ok(read_text(&bytes).map_or(Preview::Unknown, |text| Preview::Text { text }))
}

pub fn is_pdf(bytes: &[u8]) -> bool {
    bytes.starts_with(PDF)
}

/// `None` when it is something else, or when only another app can make it readable.
fn read_text(bytes: &[u8]) -> Option<String> {
    let marked = Encoding::for_bom(bytes).map(|(encoding, _)| encoding);
    let text = match (marked, str::from_utf8(bytes)) {
        (None, Ok(text)) => text.into(),
        // Excel on Windows saves CSV files like this.
        (encoding, _) => encoding.unwrap_or(WINDOWS_1252).decode(bytes).0,
    };
    // Logs can contain colors, which start with an escape character.
    let is_binary = |letter: char| letter.is_control() && !"\t\n\r\u{c}\u{1b}".contains(letter);
    let is_text = !text.contains(is_binary) && !text.starts_with("{\\rtf");
    is_text.then(|| text.into_owned())
}

/// Copies a file into a folder without replacing anything. Returns the name of the copy.
pub fn save_copy(file: &Path, folder: &Path, name: &str) -> Result<String, FileError> {
    let name = safe_name(name);
    let (start, ending) = split_ending(&name);
    let mut copy = name.clone();
    let mut number = 1;
    let mut target = loop {
        match File::create_new(folder.join(&copy)) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                number += 1;
                copy = format!("{start} {number}{ending}");
            }
            target => break target?,
        }
    };
    let path = folder.join(&copy);
    let copied = quarantine(&path)
        .and_then(|()| File::open(file))
        .and_then(|mut source| io::copy(&mut source, &mut target));
    if let Err(error) = copied {
        // Half a file is worse than none.
        let _ = fs::remove_file(&path);
        return Err(error.into());
    }
    Ok(copy)
}

#[cfg(test)]
mod tests {
    use std::{
        process::{Command, Stdio},
        time::Duration,
    };

    use tempfile::TempDir;

    use super::{system::is_quarantined, *};

    fn cache() -> (TempDir, Cache) {
        let folder = TempDir::new().unwrap();
        let cache = Cache::new(folder.path().join("files"));
        (folder, cache)
    }

    fn unfinished(cache: &Cache, content: &str) -> PathBuf {
        let path = cache.unfinished().unwrap();
        fs::write(&path, content).unwrap();
        path
    }

    #[test]
    fn startup_only_removes_transfers_of_processes_that_have_exited() {
        let (_folder, cache) = cache();
        let upload = unfinished(&cache, "first chunk");
        let folder = cache.folder.join(UNFINISHED);
        let download = folder.join(system::other_process().to_string()).join("1");
        fs::create_dir_all(download.parent().unwrap()).unwrap();
        fs::write(&download, "in progress").unwrap();

        let mut program = Command::new("hostname");
        let mut child = program.stdout(Stdio::null()).spawn().unwrap();
        let abandoned = folder.join(child.id().to_string());
        let legacy = folder.join(format!("{}-0", child.id()));
        fs::create_dir(&abandoned).unwrap();
        fs::write(abandoned.join("0"), "partial").unwrap();
        fs::write(&legacy, "partial").unwrap();
        child.wait().unwrap();

        Cache::new(cache.folder.clone()).remove_unfinished();
        assert_eq!(fs::read(upload).unwrap(), b"first chunk");
        assert_eq!(fs::read(download).unwrap(), b"in progress");
        assert!(!abandoned.exists() && !legacy.exists());
    }

    #[test]
    fn names_never_leave_their_folder_or_hide_their_ending() {
        assert_eq!(safe_name("Tea menu.pdf"), "Tea menu.pdf");
        assert_eq!(safe_name("../../.zshrc"), "_.._.zshrc");
        assert_eq!(safe_name("a/b\\c:d\n.txt"), "a_b_c_d_.txt");
        assert_eq!(safe_name(".."), "file");
        assert_eq!(safe_name(" .hidden "), "hidden");
        assert_eq!(safe_name("menu\u{202e}fdp.app"), "menu_fdp.app");
        assert_eq!(safe_name("run.command. "), "run.command");

        let long = safe_name(&format!("{}.pdf", "ü".repeat(300)));
        assert!(long.len() <= LONGEST_NAME && long.ends_with("ü.pdf"));
        let split = safe_name(&format!("a{}.pdf", "ü".repeat(300)));
        assert_eq!(split.len(), LONGEST_NAME - 1);
        assert!(split.ends_with("ü.pdf"));
        assert!(safe_name(&format!("a.{}", "b".repeat(300))).len() <= LONGEST_NAME);
        let program = format!("{}.exe", "a".repeat(LONGEST_NAME - 5));
        assert_eq!(
            safe_name(&format!("{program} .{}", "b".repeat(30))),
            program
        );
    }

    #[cfg(windows)]
    #[test]
    fn names_work_on_windows() {
        assert_eq!(safe_name("a<b>c\"d|e?f*.pdf"), "a_b_c_d_e_f_.pdf");
        assert_eq!(safe_name("nul"), "_nul");
        assert_eq!(safe_name("Con.tea.pdf"), "_Con.tea.pdf");
        assert_eq!(safe_name("AUX .txt"), "_AUX .txt");
        assert_eq!(safe_name("com1.log"), "_com1.log");
        assert_eq!(safe_name("LPT².log"), "_LPT².log");
        assert_eq!(safe_name("com10.log"), "com10.log");
        assert_eq!(safe_name("Contact.vcf"), "Contact.vcf");
    }

    #[test]
    fn only_opens_what_cannot_run() {
        for name in ["menu.pdf", "Menu.PDF", "notes.txt", "photo.heic"] {
            assert!(is_harmless(Path::new(name)), "{name}");
        }
        for name in [
            "Tea.app",
            "run.command",
            "run.sh",
            "tea.pkg",
            "tea.dmg",
            "tea.zip",
            "page.html",
            "drawing.svg",
            "macro.docm",
            "link.webloc",
            "pdf",
            "tea.pdf.scpt",
            "tea.exe",
            "tea.bat",
            "tea.lnk",
            "tea.url",
            "tea.reg",
            "tea.msi",
        ] {
            assert!(!is_harmless(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn recognizes_images_by_their_content() {
        assert_eq!(image_type(b"\x89PNG\r\n\x1a\n"), Some("image/png"));
        assert_eq!(image_type(b"RIFF....WEBPVP8 "), Some("image/webp"));
        assert_eq!(image_type(b"\0\0\0\x20ftypavif"), Some("image/avif"));
        assert_eq!(image_type(b"<svg onload='alert(1)'>"), None);
        assert_eq!(image_type(b"<html>"), None);
        assert_eq!(image_type(b""), None);

        assert!(is_image("image/png", "a"));
        assert!(is_image("binary/octet-stream", "a.PNG"));
        assert!(!is_image("image/svg+xml", "a.png"));
        assert!(!is_image("application/octet-stream", "a.svg"));
    }

    #[test]
    fn previews_files_by_their_content() {
        let folder = TempDir::new().unwrap();
        let path = folder.path().join("file");
        let show = |content: &[u8]| {
            fs::write(&path, content).unwrap();
            preview(&path).unwrap()
        };
        let text = |text: &str| Preview::Text { text: text.into() };

        assert_eq!(
            show("Tee;Preis\nGrün;5 €".as_bytes()),
            text("Tee;Preis\nGrün;5 €")
        );
        assert_eq!(show(b"\xef\xbb\xbfTee"), text("Tee"));
        assert_eq!(show(b"\xff\xfeT\0e\0e\0"), text("Tee"));
        assert_eq!(show(b"Gr\xfcn;5 \x80"), text("Grün;5 €"));
        assert_eq!(show(b""), text(""));
        assert_eq!(show(b"%PDF-1.4"), Preview::Pdf);
        assert_eq!(show(b"PK\x03\x04\0\0"), Preview::Unknown);
        assert_eq!(show(b"{\\rtf1 Tea}"), Preview::Unknown);

        let long = vec![b'a'; LONGEST_TEXT as usize + 1];
        assert_eq!(show(&long), Preview::TooLarge);
        assert!(is_too_large("tea.log", LONGEST_TEXT + 1));
        assert!(!is_too_large("Tea.PDF", LONGEST_TEXT + 1));
        assert!(is_too_large("Tea.PDF", LARGEST_PDF + 1));
    }

    #[test]
    fn keeps_the_files_of_every_account_apart() {
        let (_folder, cache) = cache();
        let file = unfinished(&cache, "tea");
        let path = cache
            .keep(&file, "me a.net", "../1", Size::Full, "../menu.pdf")
            .unwrap();

        assert!(path.starts_with(&cache.folder));
        assert!(path.ends_with("me_a_net/___1/_menu.pdf"));
        assert!(is_quarantined(&path));
        assert!(fs::metadata(&path).unwrap().permissions().readonly());
        assert_eq!(cache.find("me a.net", "../1", Size::Full).unwrap(), path);
        assert_eq!(cache.find("me a.net", "../1", Size::Small), None);
        assert_eq!(cache.find("me b.net", "../1", Size::Full), None);

        let file = unfinished(&cache, "milk");
        let other = cache
            .keep(&file, "me b.net", "../1", Size::Full, "milk.pdf")
            .unwrap();
        assert_eq!(cache.find("me b.net", "../1", Size::Full).unwrap(), other);
        let on_its_way = unfinished(&cache, "tea");
        assert!(cache.forget("me b.net"));
        assert_eq!(cache.find("me a.net", "../1", Size::Full), Some(path));
        assert!(!other.exists());
        assert!(on_its_way.exists());
        assert!(cache.forget("me a.net"));
        assert_eq!(cache.find("me a.net", "../1", Size::Full), None);
        assert!(on_its_way.exists());
    }

    #[test]
    fn only_known_accounts_keep_their_files_at_the_start() {
        let (_folder, cache) = cache();
        let keep = |most_bytes, account| {
            let file = unfinished(&cache, "12345");
            let kept = cache.keep_within(most_bytes, &file, account, "1", Size::Full, "tea.pdf");
            kept.unwrap()
        };
        let keep_both = |account| [keep(100, account), keep(4, account)];
        let [first, second, left] = ["me a.net", "me b.net", "me c.net"].map(keep_both);
        let on_its_way = unfinished(&cache, "tea");

        let known = ["me a.net", "me b.net", "me d.net"].map(str::to_owned);
        assert!(cache.forget_unknown(&known));
        assert!(first.iter().chain(&second).all(|file| file.exists()));
        assert!(left.iter().all(|file| !file.exists()));

        assert!(cache.forget_unknown(&[]));
        assert!(first.iter().chain(&second).all(|file| !file.exists()));
        assert!(on_its_way.exists());
    }

    #[test]
    fn deletes_every_copy_of_one_attachment_but_nothing_else() {
        let (folder, cache) = cache();
        let keep = |most_bytes, id, size| {
            let file = unfinished(&cache, "12345");
            let kept = cache.keep_within(most_bytes, &file, "me", id, size, "tea.png");
            kept.unwrap()
        };
        let copies = [
            keep(100, "1", Size::Full),
            keep(100, "1", Size::Small),
            keep(4, "1", Size::Full),
        ];
        let other = keep(100, "11", Size::Full);
        let saved = save_copy(&copies[0], folder.path(), "tea.png").unwrap();
        assert_eq!(cache.deletions("me", "1"), 0);

        assert!(cache.delete("me", "1"));

        assert!(copies.iter().all(|copy| !copy.exists()));
        assert!(other.exists() && folder.path().join(saved).exists());
        assert_eq!(cache.deletions("me", "1"), 1);
        assert_eq!(cache.deletions("me", "11"), 0);
        let keep_after = |deletions, id| cache.unless_deleted(deletions, "me", id, || ());
        assert_eq!(keep_after(0, "1"), None);
        assert_eq!(keep_after(1, "1"), Some(()));
        assert_eq!(keep_after(0, "11"), Some(()));
        assert!(cache.delete("me", "1"));
    }

    /// Like most Windows programs, this one does not let others delete what it has open.
    #[cfg(windows)]
    #[test]
    fn a_file_that_is_open_is_hidden_and_goes_once_it_is_closed() {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;

        let (_folder, cache) = cache();
        let keep = |content| {
            let file = unfinished(&cache, content);
            cache.keep(&file, "me", "1", Size::Full, "tea.txt")
        };
        let path = keep("secret").unwrap();
        let mut options = fs::OpenOptions::new();
        let open = options.read(true).share_mode(FILE_SHARE_READ).open(&path);
        let open = open.unwrap();

        assert!(!cache.delete("me", "1"));
        assert_eq!(cache.find("me", "1", Size::Full), None);
        assert!(!cache.remove_deleted());
        // Nothing else that makes space may bring it back.
        let other = unfinished(&cache, "tea");
        let other = cache.keep_within(3, &other, "me", "2", Size::Full, "tea.txt");
        other.unwrap();
        assert!(!cache.forget("me"));
        assert!(!cache.forget_unknown(&[]));
        assert_eq!(cache.find("me", "1", Size::Full), None);
        drop(open);
        // The next start knows nothing but the folder.
        let cache = Cache::new(cache.folder.clone());
        assert_eq!(cache.find("me", "1", Size::Full), None);
        assert!(cache.remove_deleted());
        assert!(!path.parent().unwrap().exists());
        assert!(cache.forget_unknown(&[]));
        assert!(!cache.folder.join("me").exists());
    }

    #[test]
    fn a_file_that_jira_still_has_can_be_downloaded_again() {
        let (_folder, cache) = cache();
        let keep = || {
            let file = unfinished(&cache, "tea");
            cache.keep(&file, "me", "1", Size::Full, "tea.txt").unwrap()
        };
        // As if the deletion could not finish.
        fs::write(keep().with_file_name(DELETED), "").unwrap();
        assert_eq!(cache.find("me", "1", Size::Full), None);

        let path = keep();

        assert_eq!(cache.find("me", "1", Size::Full), Some(path));
    }

    #[test]
    fn a_newer_file_replaces_the_one_with_the_same_id() {
        let (_folder, cache) = cache();
        let keep = |content| {
            let file = unfinished(&cache, content);
            cache
                .keep(&file, "me", "1", Size::Small, "picture")
                .unwrap()
        };
        let created = |path| fs::metadata(path).unwrap().created().unwrap();
        let old = created(keep("old"));
        std::thread::sleep(Duration::from_millis(50));

        let path = keep("new");
        assert_eq!(fs::read(&path).unwrap(), b"new");
        // The age of a picture decides when it is downloaded again.
        assert!(created(path) > old);
    }

    #[test]
    fn oversized_files_can_be_opened_and_saved_without_evicting_cached_files() {
        let (folder, cache) = cache();
        let keep = |account, id, text| {
            let file = unfinished(&cache, text);
            cache
                .keep_within(5, &file, account, id, Size::Full, "tea.pdf")
                .unwrap()
        };
        // The same user on two sites, which can use the same IDs.
        let small = keep("me a.net", "1", "12345");
        let large = keep("me a.net", "2", "123456");
        let other = keep("me b.net", "2", "654321");
        cache.remove_unfinished();
        assert_eq!(cache.find("me a.net", "1", Size::Full), Some(small));
        assert_eq!(cache.find("me a.net", "2", Size::Full), None);
        assert!(large.ends_with("tea.pdf"));
        assert!(fs::metadata(&large).unwrap().permissions().readonly());
        assert!(is_quarantined(&large));
        let copy = save_copy(&large, folder.path(), "tea.pdf").unwrap();
        assert!(cache.forget("me b.net"));
        assert!(!other.exists());
        assert_eq!(fs::read(&large).unwrap(), b"123456");
        assert!(cache.forget("me a.net"));
        assert!(!large.exists());
        assert_eq!(fs::read(folder.path().join(copy)).unwrap(), b"123456");
    }

    #[test]
    fn removes_the_files_that_were_not_needed_for_the_longest_time() {
        let (_folder, cache) = cache();
        // The limit is one for all accounts together.
        let account = |id: &str| if id == "2" { "me b.net" } else { "me a.net" };
        let keep = |id: &str| {
            let file = unfinished(&cache, "12345");
            cache
                .keep_within(10, &file, account(id), id, Size::Full, "a.txt")
                .unwrap()
        };
        for (id, age) in [("1", 20), ("2", 30)] {
            let time = SystemTime::now() - Duration::from_secs(age);
            set_modified(&keep(id), time).unwrap();
        }
        let is_there = |id: &str| cache.place(account(id), id, Size::Full).exists();

        keep("3");
        assert!(is_there("1") && !is_there("2") && is_there("3"));

        cache.find(account("1"), "1", Size::Full).unwrap();
        keep("4");
        assert!(is_there("1") && !is_there("3") && is_there("4"));
    }

    #[test]
    fn downloads_at_the_same_time_do_not_disturb_each_other() {
        let (_folder, cache) = cache();
        std::thread::scope(|threads| {
            for thread in 0..4 {
                let cache = &cache;
                threads.spawn(move || {
                    for number in 0..15 {
                        let file = unfinished(cache, "12345");
                        let id = format!("{thread}-{number}");
                        cache
                            .keep_within(10, &file, "me", &id, Size::Full, "a.txt")
                            .unwrap();
                    }
                });
            }
        });
    }

    #[test]
    fn a_copy_never_replaces_another_file() {
        let (folder, cache) = cache();
        let file = unfinished(&cache, "tea");
        let downloads = folder.path();
        fs::write(downloads.join("menu.pdf"), "mine").unwrap();

        let save = || save_copy(&file, downloads, "menu.pdf").unwrap();
        assert_eq!([save(), save()], ["menu 2.pdf", "menu 3.pdf"]);

        assert_eq!(fs::read(downloads.join("menu.pdf")).unwrap(), b"mine");
        let copy = downloads.join("menu 2.pdf");
        assert_eq!(fs::read(&copy).unwrap(), b"tea");
        assert!(is_quarantined(&copy));
        assert!(!fs::metadata(&copy).unwrap().permissions().readonly());
    }
}
