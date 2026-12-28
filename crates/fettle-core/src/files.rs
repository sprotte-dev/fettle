//! Files of attachments on this Mac. They come from other people, so neither their names nor
//! what is in them can be trusted.

use std::{
    fs::{self, File, Permissions},
    hash::{DefaultHasher, Hash, Hasher},
    io,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{self, Command},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

/// What Fettle keeps before it removes the files that nobody has looked at for the longest time.
const MOST_BYTES: u64 = 500_000_000;
/// The file system allows 255 bytes, and a copy may need a number.
const LONGEST_NAME: usize = 200;
/// Files that are still on their way.
const UNFINISHED: &str = "unfinished";
/// What macOS checks before it opens a file from the internet.
const QUARANTINE: &str = "com.apple.quarantine";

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
/// or a setting, and new kinds of those appear with every version of macOS.
const HARMLESS: &str = "pdf txt md csv tsv log json yaml yml \
    doc docx xls xlsx ppt pptx rtf odt ods odp pages numbers key \
    png jpg jpeg gif webp bmp avif heic tif tiff \
    mp3 m4a wav aac flac mp4 m4v mov eml ics vcf";

#[derive(Debug, thiserror::Error)]
#[error("The file could not be saved on this Mac: {0}")]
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
}

impl Cache {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder }
    }

    /// Finds the file and notes that it is still needed.
    pub fn find(&self, account: &str, id: &str, size: Size) -> Option<PathBuf> {
        let path = first_file(&self.place(account, id, size))?;
        // Without the note, the file is only removed a little earlier.
        let _ = File::open(&path).and_then(|file| file.set_modified(SystemTime::now()));
        Some(path)
    }

    /// A new place for a file that is on its way.
    pub fn unfinished(&self) -> Result<PathBuf, FileError> {
        static COUNT: AtomicU64 = AtomicU64::new(0);
        let folder = self.folder.join(UNFINISHED);
        fs::create_dir_all(&folder)?;
        let number = COUNT.fetch_add(1, Ordering::Relaxed);
        Ok(folder.join(format!("{}-{number}", process::id())))
    }

    /// Removes what an earlier start of the app has left behind.
    pub fn remove_unfinished(&self) {
        // Usually there is nothing.
        let _ = fs::remove_dir_all(self.folder.join(UNFINISHED));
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
        fs::set_permissions(unfinished, Permissions::from_mode(0o444))?;
        let place = self.place(account, id, size);
        fs::create_dir_all(&place)?;
        let path = place.join(safe_name(name));
        fs::rename(unfinished, &path)?;
        self.make_space(most_bytes, &path);
        Ok(path)
    }

    /// Removes the files of every account except this one.
    pub fn forget_others(&self, account: Option<&str>) {
        let kept = [Some(UNFINISHED.to_owned()), account.map(folder_name)];
        for folder in fs::read_dir(&self.folder).into_iter().flatten().flatten() {
            let name = folder.file_name().into_string().ok();
            if !kept.contains(&name) {
                // What is left goes the next time.
                let _ = fs::remove_dir_all(folder.path());
            }
        }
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
        let mut accounts = folders(&self.folder);
        accounts.retain(|account| !account.ends_with(UNFINISHED));
        let mut files = Vec::new();
        for place in accounts.iter().flat_map(|account| folders(account)) {
            if let Some(path) = first_file(&place)
                && let Ok(about) = fs::metadata(path)
                && let Ok(needed) = about.modified()
            {
                files.push((needed, about.len(), place));
            }
        }
        let mut bytes: u64 = files.iter().map(|(_, size, _)| size).sum();
        files.sort();
        for (_, size, place) in files {
            if bytes <= most_bytes {
                break;
            }
            if newest.starts_with(&place) {
                continue;
            }
            match fs::remove_dir_all(place) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => {}
                _ => bytes -= size,
            }
        }
    }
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
        !letter.is_control() && !turns_text && !matches!(letter, '/' | '\\' | ':')
    };
    let name = name.replace(|letter| !is_kept(letter), "_");
    let is_edge = |letter: char| letter == '.' || letter.is_whitespace();
    let name = name.trim_matches(is_edge);
    if name.is_empty() {
        return "file".into();
    }
    let (start, ending) = split_ending(name);
    format!("{}{ending}", shorten(start, LONGEST_NAME - ending.len()))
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

/// Marks a file as downloaded. macOS then checks it before it runs, and asks the user.
fn quarantine(path: &Path) -> io::Result<()> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    let seconds = now.unwrap_or_default().as_secs();
    let status = Command::new("/usr/bin/xattr")
        .args(["-w", QUARANTINE, &format!("0081;{seconds:x};Fettle;")])
        .arg(path)
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other("macOS could not mark it as downloaded"))
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tempfile::TempDir;

    use super::*;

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

    fn is_quarantined(path: &Path) -> bool {
        let list = Command::new("/usr/bin/xattr").arg(path).output().unwrap();
        String::from_utf8(list.stdout).unwrap().contains(QUARANTINE)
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
        assert!(safe_name(&format!("a.{}", "b".repeat(300))).len() <= LONGEST_NAME);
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
        assert_eq!(cache.find("me a.net", "../1", Size::Full), Some(path));
        assert_eq!(cache.find("me a.net", "../1", Size::Small), None);
        assert_eq!(cache.find("me b.net", "../1", Size::Full), None);

        let on_its_way = unfinished(&cache, "tea");
        cache.forget_others(Some("me a.net"));
        assert!(cache.find("me a.net", "../1", Size::Full).is_some());
        cache.forget_others(None);
        assert_eq!(cache.find("me a.net", "../1", Size::Full), None);
        assert!(on_its_way.exists());
    }

    #[test]
    fn removes_the_files_that_were_not_needed_for_the_longest_time() {
        let (_folder, cache) = cache();
        let keep = |id: &str| {
            let file = unfinished(&cache, "12345");
            cache
                .keep_within(10, &file, "me", id, Size::Full, "a.txt")
                .unwrap()
        };
        for (id, age) in [("1", 20), ("2", 30)] {
            let time = SystemTime::now() - Duration::from_secs(age);
            File::open(keep(id)).unwrap().set_modified(time).unwrap();
        }
        let is_there = |id: &str| cache.place("me", id, Size::Full).exists();

        keep("3");
        assert!(is_there("1") && !is_there("2") && is_there("3"));

        cache.find("me", "1", Size::Full).unwrap();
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
