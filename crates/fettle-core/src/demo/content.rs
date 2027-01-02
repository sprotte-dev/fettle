//! Made-up files, links and comments. One issue has all of them.

use std::{fs, path::Path};

use jiff::{SignedDuration, Timestamp};
use serde_json::{Value, json};

use super::{
    PICTURED, SITE, fields, key, me, paragraph, people, picture, project_of, status, summary,
};
use crate::{
    change::document,
    files::{Cache, FileError, MOST_BYTES, Size, is_image, picture_id},
    issue::{
        Attachment, Comment, CommentRights, Content, Deletable, Link, LinkType, LinkedIssue,
        WebLink,
    },
    jira::links::NewWebLink,
    store::{Changed, Store, StoreError},
};

/// The issue that has everything.
pub(super) const SHOWCASE: usize = 1;
/// Jira sends the latest 20 of them with the issue.
pub(super) const COMMENTS: u32 = 37;
const ACCOUNT: &str = "demo";

/// By ID. The two called "steam.png" can only be told apart by their media ID.
const FILES: [(&str, &str); 11] = [
    ("1", "kettle.png"),
    ("2", "steam.png"),
    ("3", "steam.png"),
    ("4", "Tea menu.pdf"),
    (
        "5",
        "Notes about the spare kettle and everything else that is in the cupboard.txt",
    ),
    ("6", "descale.command"),
    ("7", "cupboard.png"),
    ("8", "Tea prices.csv"),
    ("9", "Tea labels.zip"),
    ("10", "How to descale.md"),
    ("11", "kettle.json"),
];
const PICTURE: (usize, usize) = (640, 400);

pub(super) const ALL_RIGHTS: CommentRights = CommentRights {
    can_edit: true,
    can_delete: true,
};

pub(super) fn content(number: usize, updated: Timestamp) -> Content {
    let link = |id: &str, relation: &str, issue: LinkedIssue| Link {
        id: format!("{number}-{id}"),
        relation: relation.into(),
        issue,
    };
    if number != SHOWCASE {
        return Content {
            links: match number % 3 {
                0 => Vec::new(),
                1 => vec![link("1", "blocks", linked(number + 2))],
                _ => vec![link("1", "relates to", linked(number + 4))],
            },
            web_links: Some(Vec::new()),
            fields: Some(fields::filled(number, updated)),
            form: Some(fields::form(&project_of(number))),
            rights: Some(ALL_RIGHTS),
            deletable: Some(Deletable::All),
            ..Default::default()
        };
    }
    let not_saved = LinkedIssue {
        id: "9001".into(),
        key: "ATTIC-12".into(),
        summary: "Find the old teapot".into(),
        status: status(1),
    };
    Content {
        attachments: FILES
            .iter()
            .zip(0..)
            .map(|(&(id, name), hours)| {
                let author = &people()[hours as usize % 3];
                Attachment {
                    id: id.into(),
                    name: name.into(),
                    size: file(id, name, PICTURE).len() as u64,
                    author: Some(author.name.clone()),
                    author_id: Some(author.id.clone()),
                    created: updated - SignedDuration::from_hours(hours * 20 + 1),
                    is_image: is_image("", name),
                    media_id: Some(media_id(id)),
                }
            })
            .collect(),
        links: vec![
            link("1", "is blocked by", linked(2)),
            link("2", "blocks", linked(7)),
            link("3", "blocks", not_saved),
            link("4", "relates to", linked(22)),
        ],
        web_links: Some(web_links()),
        subtasks: vec![linked(3), linked(5), linked(9)],
        fields: Some(fields::filled(number, updated)),
        form: Some(fields::form(&project_of(number))),
        rights: Some(ALL_RIGHTS),
        deletable: Some(Deletable::All),
    }
}

/// As people and apps add them. Confluence does not tell the titles of its pages.
fn web_links() -> Vec<WebLink> {
    let mut links = [
        ("https://design.example.com/kettle/whistle", "Design of the new whistle"),
        ("https://demo.example.com/wiki/pages/viewpage.action?pageId=1201", "Page"),
        ("https://help.example.org/cases/418", "CASE-418"),
        (
            "https://www.example.com/manuals/kettle.html",
            "Manual of the kettle, with everything about descaling, the lid, the filter and the whistle",
        ),
    ]
    .iter()
    .zip(1..)
    .filter_map(|((url, title), id): (_, u32)| WebLink::new(id.to_string(), url, (*title).into()))
    .collect::<Vec<_>>();
    links[1].relation = Some("mentioned in".into());
    links[1].app = Some("Confluence".into());
    links[2].summary = Some("The kettle stays silent when it boils".into());
    links[2].relation = Some("is caused by".into());
    links[2].app = Some("Help desk".into());
    links
}

fn linked(number: usize) -> LinkedIssue {
    LinkedIssue {
        id: number.to_string(),
        key: key(number),
        summary: summary(number).into(),
        status: status(number),
    }
}

fn media_id(id: &str) -> String {
    format!("00000000-0000-4000-8000-{id:0>12}")
}

fn image(id: &str, name: &str) -> Value {
    json!({ "type": "mediaSingle", "attrs": { "layout": "center" }, "content": [
        { "type": "media", "attrs": {
            "type": "file", "id": media_id(id), "collection": "", "alt": name,
            "width": PICTURE.0, "height": PICTURE.1,
        } },
    ] })
}

pub(super) fn description() -> Value {
    json!({ "type": "doc", "version": 1, "content": [
        checked("The handle gets hot", "warning"),
        paragraph("The water boils, but nobody hears it. This is the one in the kitchen:"),
        image("1", "kettle.png"),
        paragraph("It looked different last year, but that picture is gone:"),
        image("99", "last-year.png"),
        paragraph("The menu shows which tea needs boiling water."),
        { "type": "mediaGroup", "content": [
            { "type": "media", "attrs": {
                "type": "file", "id": media_id("4"), "collection": "", "alt": "Tea menu.pdf",
            } },
        ] },
    ] })
}

/// With one of the emojis that only Jira has.
fn checked(what: &str, emoji: &str) -> Value {
    let name = format!(":{emoji}:");
    json!({ "type": "paragraph", "content": [
        { "type": "text", "text": format!("{what} ") },
        { "type": "emoji", "attrs": {
            "id": format!("atlassian-{emoji}"), "shortName": name, "text": name,
        } },
    ] })
}

/// All comments of the issue that has everything, oldest first.
pub(super) fn comments(updated: Timestamp) -> Vec<Comment> {
    let texts = [
        "Still silent this morning.",
        "I have asked the supplier.",
        "Has anyone looked inside?",
        "The lid was not closed. It is still silent with the lid closed.",
    ];
    let file_link = |id: &str, name: &str| {
        json!({ "type": "text", "text": name, "marks": [{ "type": "link", "attrs": {
            "href": format!("{SITE}/rest/api/3/attachment/content/{id}"),
        } }] })
    };
    (0..COMMENTS as usize)
        .map(|index| {
            let mut body = document(texts[index % texts.len()]);
            let content = body["content"].as_array_mut().expect("it has a paragraph");
            match index {
                5 => content.push(image("7", "cupboard.png")),
                35 => content.push(json!({ "type": "paragraph", "content": [
                    { "type": "text", "text": "Please use " },
                    file_link("8", "Tea prices.csv"),
                    { "type": "text", "text": " and print the " },
                    file_link("9", "labels"),
                    { "type": "text", "text": "." },
                ] })),
                34 => content.push(image("3", "steam.png")),
                36 => content.extend([
                    checked("Lid closed", "check_mark"),
                    checked("Water boils", "check_mark"),
                    checked("Whistle", "cross_mark"),
                    checked("Taste of the tea", "green_star"),
                    checked("Taste of the water", "red_star"),
                    checked("Approved by", "logo_jira"),
                ]),
                _ => {}
            }
            // The first one is a reply to a comment that has to be loaded.
            let first = match index {
                18 => Some(9),
                33 | 35 => Some(32),
                _ => None,
            };
            Comment {
                id: format!("{SHOWCASE}-{index}"),
                parent_id: first.map(|first| format!("{SHOWCASE}-{first}")),
                author: Some(people()[index % 3].clone()),
                created: updated - SignedDuration::from_hours((COMMENTS as usize - index) as i64),
                updated: None,
                body,
                is_waiting: false,
                is_internal: false,
            }
        })
        .collect()
}

/// What Jira would answer when it is asked for all comments.
pub fn all_comments(store: &Store, issue_id: &str) -> Result<Vec<Comment>, StoreError> {
    let details = store.issue(issue_id)?.ok_or(StoreError::UnknownIssue)?;
    if issue_id == SHOWCASE.to_string() {
        return Ok(comments(details.issue.updated));
    }
    let comments = details.comments.into_iter();
    Ok(comments.filter(|comment| !comment.is_waiting).collect())
}

pub fn link_types() -> Vec<LinkType> {
    [
        ("1", "blocks", "is blocked by"),
        ("2", "duplicates", "is duplicated by"),
        ("3", "relates to", "relates to"),
    ]
    .map(|(id, outward, inward)| LinkType {
        id: id.into(),
        outward: outward.into(),
        inward: inward.into(),
    })
    .into()
}

pub fn add_link(
    store: &mut Store,
    type_id: &str,
    from: &str,
    to: &str,
) -> Result<Changed, StoreError> {
    let types = link_types();
    let kind = types.iter().find(|kind| kind.id == type_id);
    let kind = kind.unwrap_or(&types[0]);
    let id = format!("new-{}", Timestamp::now().as_millisecond());
    let mut changed = Changed::default();
    for (issue, relation, other) in [(from, &kind.outward, to), (to, &kind.inward, from)] {
        let other = store.issue(other)?.ok_or(StoreError::UnknownIssue)?.issue;
        let link = Link {
            id: id.clone(),
            relation: relation.clone(),
            issue: LinkedIssue {
                id: other.id,
                key: other.key,
                summary: other.summary,
                status: other.status,
            },
        };
        changed.extend(store.change_content(ACCOUNT, issue, |content| {
            content.get_or_insert_default().links.push(link);
        })?);
    }
    Ok(changed)
}

pub fn remove_link(store: &mut Store, issue_id: &str, id: &str) -> Result<Changed, StoreError> {
    store.change_content(ACCOUNT, issue_id, |content| {
        if let Some(content) = content {
            content.links.retain(|link| link.id != id);
        }
    })
}

pub fn add_web_link(
    store: &mut Store,
    issue_id: &str,
    new: NewWebLink,
) -> Result<Changed, StoreError> {
    let id = format!("new-{}", Timestamp::now().as_millisecond());
    store.change_content(ACCOUNT, issue_id, |content| {
        let links = content
            .get_or_insert_default()
            .web_links
            .get_or_insert_default();
        links.extend(WebLink::new(id, &new.url, new.title));
    })
}

pub fn remove_web_link(store: &mut Store, issue_id: &str, id: &str) -> Result<Changed, StoreError> {
    store.change_content(ACCOUNT, issue_id, |content| {
        if let Some(links) = content
            .as_mut()
            .and_then(|content| content.web_links.as_mut())
        {
            links.retain(|link| link.id != id);
        }
    })
}

/// Keeps a file as if Jira had it now.
pub fn attach(
    store: &mut Store,
    files: &Cache,
    issue_id: &str,
    name: &str,
    path: &Path,
) -> Result<Changed, StoreError> {
    let created = Timestamp::now();
    let id = format!("new-{}", created.as_nanosecond());
    let media_id = Some(media_id(&id));
    let size = fs::metadata(path)?.len();
    // The demo has no Jira to download the file again.
    if size > MOST_BYTES {
        return Err(StoreError::DemoFileTooLarge);
    }
    let kept = files
        .keep(path, ACCOUNT, &id, Size::Full, name)
        .map_err(|FileError(error)| error)?;
    let attachment = Attachment {
        id,
        name: name.into(),
        size,
        author: Some(me().name),
        author_id: Some(me().id),
        created,
        is_image: is_image("", name),
        media_id,
    };
    let result = store.change_content(ACCOUNT, issue_id, |content| {
        content.get_or_insert_default().attachments.push(attachment);
    });
    if result.is_err() {
        let _ = fs::remove_file(kept);
    }
    result
}

/// Puts the files where downloads would be.
pub(super) fn fill(files: &Cache) -> Result<(), FileError> {
    // The next start tries again what Windows keeps.
    files.forget(ACCOUNT);
    for (id, name) in FILES {
        for (size, picture) in [(Size::Full, PICTURE), (Size::Small, (96, 60))] {
            if size == Size::Small && !is_image("", name) {
                continue;
            }
            let path = files.unfinished()?;
            fs::write(&path, file(id, name, picture))?;
            files.keep(&path, ACCOUNT, id, size, name)?;
        }
    }
    for (person, variant) in PICTURED.iter().zip(1..) {
        let path = files.unfinished()?;
        fs::write(&path, png((96, 96), variant))?;
        let id = picture_id(&picture(person));
        files.keep(&path, ACCOUNT, &id, Size::Small, "picture")?;
    }
    Ok(())
}

fn file(id: &str, name: &str, picture: (usize, usize)) -> Vec<u8> {
    match name.rsplit_once('.') {
        Some((_, "png")) => png(picture, id.parse().unwrap_or_default()),
        Some((_, "pdf")) => PDF.into(),
        Some((_, "csv")) => PRICES.into(),
        Some((_, "md")) => DESCALING.into(),
        Some((_, "json")) => KETTLE.into(),
        Some((_, "zip")) => b"PK\x05\x06".iter().copied().chain([0; 18]).collect(),
        Some((_, "command")) => "#!/bin/sh\necho 'Descaling'\n".into(),
        _ => "The spare kettle is in the cupboard next to the window.\n".into(),
    }
}

/// With semicolons, like Excel in many countries.
const PRICES: &str = "Tea;Origin;Price per 100 g;Note
Sencha;Japan;8,90;80 °C, two minutes
Assam;India;5,20;\"Strong; good with milk\"
Earl Grey;Blend;6,40;
Rooibos;South Africa;4,10;\"No caffeine.
Also good cold.\"
";

const DESCALING: &str = "---
owner: Kitchen
---
# How to descale the kettle

Do this **every month**, or when it gets *loud*. See [the supplier](https://example.com/descale).

1. Fill it with `1 l` of water
2. Add the vinegar
   - White vinegar only
   - ~~Red vinegar~~
3. Boil it twice

- [x] Buy vinegar
- [ ] Tell everyone

> Never use it for tea in between.

| Water | Vinegar |
| --- | --- |
| 1 l | 100 ml |

```sh
kettle --descale --times 2
```
";

const KETTLE: &str = r#"{
  "name": "Spare kettle",
  "litres": 1.7,
  "whistles": false,
  "owner": null,
  "tags": ["kitchen", "urgent"],
  "note": "He said \"boil it twice\""
}
"#;

const PDF: &str = "%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 47>>stream
BT /F1 18 Tf 40 100 Td (Green tea: 80 C) Tj ET 
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
";

/// A cup in front of a wall. `variant` decides about the colors.
fn png((width, height): (usize, usize), variant: usize) -> Vec<u8> {
    const COLORS: [[u8; 3]; 4] = [
        [98, 184, 174],
        [232, 163, 90],
        [120, 144, 196],
        [196, 120, 140],
    ];
    let [red, green, blue] = COLORS[variant % COLORS.len()];
    let color_at = |x: usize, y: usize| {
        // As if the picture was 640 points wide.
        let (x, y) = (x * 640 / width, y * 400 / height);
        let is_in_circle = |cx: usize, cy: usize, radius: usize| {
            x.abs_diff(cx).pow(2) + y.abs_diff(cy).pow(2) < radius.pow(2)
        };
        let is_cup = y > 160 && is_in_circle(300, 160, 130);
        let is_handle = is_in_circle(430, 200, 48) && !is_in_circle(430, 200, 28);
        let is_steam = y < 140
            && y > 50
            && [250, 300, 350].iter().any(|line| {
                let bend = (y / 6 % 8).abs_diff(4) * 3;
                x.abs_diff(line + bend) < 5
            });
        match () {
            () if is_cup || is_handle => [red, green, blue],
            () if is_steam => [255, 255, 255],
            () if y > 300 => [122, 96, 76],
            () => [70, 82, 92],
        }
    };
    let mut pixels = Vec::with_capacity((width * 3 + 1) * height);
    for y in 0..height {
        // Every row says how it is filtered: not at all.
        pixels.push(0);
        pixels.extend((0..width).flat_map(|x| color_at(x, y)));
    }

    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut chunk = |kind: &[u8; 4], data: &[u8]| {
        let start = png.len() + 4;
        png.extend((data.len() as u32).to_be_bytes());
        png.extend(kind);
        png.extend(data);
        let checksum = crc32(&png[start..]);
        png.extend(checksum.to_be_bytes());
    };
    let size = [width as u32, height as u32].map(u32::to_be_bytes).concat();
    chunk(b"IHDR", &[&size[..], &[8, 2, 0, 0, 0]].concat());
    chunk(b"IDAT", &zlib(&pixels));
    chunk(b"IEND", &[]);
    png
}

/// The format of zlib without compressing anything, which saves a dependency.
fn zlib(data: &[u8]) -> Vec<u8> {
    let mut result = vec![0x78, 0x01];
    let mut blocks = data.chunks(usize::from(u16::MAX)).peekable();
    while let Some(block) = blocks.next() {
        let length = block.len() as u16;
        result.push(u8::from(blocks.peek().is_none()));
        result.extend(length.to_le_bytes());
        result.extend((!length).to_le_bytes());
        result.extend(block);
    }
    let (a, b) = data.iter().fold((1_u32, 0_u32), |(a, b), byte| {
        let a = (a + u32::from(*byte)) % 65521;
        (a, (b + a) % 65521)
    });
    result.extend((b << 16 | a).to_be_bytes());
    result
}

fn crc32(data: &[u8]) -> u32 {
    !data.iter().fold(!0, |mut crc, byte| {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = crc >> 1 ^ (0xedb8_8320 & (crc & 1).wrapping_neg());
        }
        crc
    })
}
