//! Releases of the chosen projects, and which issues are in them.

use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, params};

use super::{
    Changed, Store, StoreError, all_lists,
    issues::expect_account,
    json,
    lists::{account, add_to_list, remove_from_list, remove_unused_lists},
    read_json,
};
use crate::{
    change::{Change, Edit, EntriesEdit, FieldEdit},
    fields::{Choice, FIX_VERSIONS, FieldValue},
    issue::IssueDetails,
    list::{ListId, Release},
};

impl Store {
    /// Replaces the releases of a project. Those that are gone take their lists with them.
    pub(crate) fn save_releases(
        &mut self,
        project_id: &str,
        releases: &[Release],
    ) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        if releases_of(&transaction, project_id)? == releases {
            return Ok(Changed::default());
        }
        transaction.execute("DELETE FROM releases WHERE project_id = ?1", [project_id])?;
        for (release, position) in releases.iter().zip(0_u32..) {
            transaction.execute(
                "INSERT OR REPLACE INTO releases (id, project_id, position, release)
                 VALUES (?1, ?2, ?3, ?4)",
                params![release.id, project_id, position, json(release)],
            )?;
        }
        let account = account(&transaction)?;
        let mut changed = remove_unused_lists(&transaction, &account)?;
        transaction.commit()?;
        changed.projects = true;
        Ok(changed)
    }

    /// Adds a release at the end, or updates it in its place. What Jira has just answered to a change
    /// says nothing about its issues.
    pub(crate) fn save_release(
        &mut self,
        account: &str,
        release: &Release,
    ) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        expect_account(&transaction, account)?;
        let known = releases_of(&transaction, &release.project_id)?
            .into_iter()
            .find(|known| known.id == release.id);
        let release = Release {
            issues: known.map(|known| known.issues).unwrap_or_default(),
            ..release.clone()
        };
        transaction.execute(
            "INSERT INTO releases (id, project_id, position, release)
             SELECT ?1, ?2, coalesce(max(position) + 1, 0), ?3 FROM releases
             WHERE project_id = ?2
             ON CONFLICT DO UPDATE SET release = excluded.release",
            [&release.id, &release.project_id, &json(&release)],
        )?;
        outdate(&transaction, &release.project_id)?;
        transaction.commit()?;
        Ok(Changed {
            projects: true,
            ..Default::default()
        })
    }

    pub(crate) fn remove_release(
        &mut self,
        account: &str,
        id: &str,
    ) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        expect_account(&transaction, account)?;
        let project_id: Option<String> = transaction
            .query_row(
                "DELETE FROM releases WHERE id = ?1 RETURNING project_id",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(project_id) = project_id {
            outdate(&transaction, &project_id)?;
        }
        let mut changed = remove_unused_lists(&transaction, account)?;
        transaction.commit()?;
        changed.projects = true;
        Ok(changed)
    }

    pub(crate) fn release(&self, id: &str) -> Result<Option<Release>, StoreError> {
        let release = self
            .db
            .query_row("SELECT release FROM releases WHERE id = ?1", [id], |row| {
                read_json(row, "release")
            })
            .optional()?;
        Ok(release)
    }
}

/// The user has just changed a release, so all of them load again even if nobody looks at them.
fn outdate(db: &Connection, project_id: &str) -> Result<(), StoreError> {
    db.execute(
        "UPDATE lists SET state = json_set(state, '$.fullySynced', NULL, '$.touched', ?2)
         WHERE name = ?1",
        [
            json(&ListId::Releases(project_id.into())),
            Timestamp::now().to_string(),
        ],
    )?;
    Ok(())
}

fn releases_of(db: &Connection, project_id: &str) -> Result<Vec<Release>, StoreError> {
    let releases = db
        .prepare("SELECT release FROM releases WHERE project_id = ?1 ORDER BY position")?
        .query_map([project_id], |row| read_json(row, "release"))?
        .collect::<Result<_, _>>()?;
    Ok(releases)
}

/// Whether the edit puts an issue into the release (`true`) or takes it out. `None` when it does
/// neither.
fn puts_into(edit: &Edit, release_id: &str) -> Option<bool> {
    let contains = |entries: &[Choice]| entries.iter().any(|entry| entry.id == release_id);
    match edit {
        Edit::Entries(EntriesEdit {
            field,
            added,
            removed,
        }) if field.id == FIX_VERSIONS => {
            (contains(added) || contains(removed)).then(|| contains(added))
        }
        Edit::Field(FieldEdit { field, value }) if field.id == FIX_VERSIONS => {
            let entries = value.as_ref().map_or_else(Vec::new, FieldValue::entries);
            Some(contains(&entries))
        }
        Edit::Status(new) => {
            let value = new.value_of(FIX_VERSIONS)?;
            Some(contains(&value.entries()))
        }
        _ => None,
    }
}

/// The issues that unsent changes put into a release, and those that they take out of it.
pub(super) fn moved_by<'a>(unsent: &'a [Change], id: &str) -> (Vec<&'a str>, Vec<&'a str>) {
    let (mut added, mut removed) = (Vec::new(), Vec::new());
    for change in unsent {
        let Some(is_added) = puts_into(&change.edit, id) else {
            continue;
        };
        let issue_id = change.issue_id.as_str();
        // The latest change counts.
        added.retain(|other| *other != issue_id);
        removed.retain(|other| *other != issue_id);
        if is_added {
            added.push(issue_id);
        } else {
            removed.push(issue_id);
        }
    }
    (added, removed)
}

/// The saved lists of the releases that the edit is about, and whether it puts the issue into them.
pub(super) fn touched_by(db: &Connection, edit: &Edit) -> Result<Vec<(ListId, bool)>, StoreError> {
    let lists = all_lists(db)?.into_iter().filter_map(|list| {
        let ListId::Release(id) = &list else {
            return None;
        };
        let is_added = puts_into(edit, id)?;
        Some((list, is_added))
    });
    Ok(lists.collect())
}

/// The saved lists of the releases that a new issue is in.
pub(super) fn releases_with(
    db: &Connection,
    details: &IssueDetails,
) -> Result<Vec<ListId>, StoreError> {
    let fields = (details.content.iter()).flat_map(|content| content.fields.iter().flatten());
    let releases: Vec<_> = fields
        .filter(|filled| filled.field.id == FIX_VERSIONS)
        .flat_map(|filled| filled.value.entries())
        .map(|release| ListId::Release(release.id))
        .collect();
    let lists = all_lists(db)?.into_iter();
    Ok(lists.filter(|list| releases.contains(list)).collect())
}

/// Does what Jira has just done. The next sync could be a minute away.
pub(super) fn move_issue(
    db: &Connection,
    issue_id: &str,
    lists: &[(ListId, bool)],
) -> Result<(), StoreError> {
    for (list, is_added) in lists {
        if *is_added {
            add_to_list(db, list, issue_id)?;
        } else {
            remove_from_list(db, list, issue_id)?;
        }
    }
    Ok(())
}
