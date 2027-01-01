//! The fields that the user has chosen for lists. Loading all of them for every issue would make
//! lists slow, because a site can have hundreds.

use rusqlite::{Connection, OptionalExtension};

#[cfg(debug_assertions)]
use super::json;
use super::{
    Changed, Store, StoreError, all_lists, choice, lists::account, read_ids, read_json,
    save_choices, save_setting,
};
#[cfg(debug_assertions)]
use crate::fields::FieldValue;
use crate::fields::{FieldChoice, SiteField, kind_in_every_list};

/// The setting with the IDs of the chosen fields.
const CHOSEN: &str = "listFields";
const ALL: &str = "fields";
const FLAGS: &str = "flags";
const WATCHING: &str = "watching";

impl Store {
    /// All fields of the site that lists can show, by name.
    pub fn list_fields(&self) -> Result<Vec<FieldChoice>, StoreError> {
        let chosen = chosen(&self.db)?;
        let all: Vec<SiteField> = choice(&self.db, ALL)?.unwrap_or_default();
        let fields = all.into_iter().map(|field| FieldChoice {
            is_chosen: chosen.contains(&field.field.id),
            field,
        });
        Ok(fields.collect())
    }

    /// Replaces the fields of the site. The user's choice stays. `flags` are the IDs of those that
    /// flag an issue: every list has them, like a field that the user has chosen.
    pub fn save_site_fields(
        &mut self,
        fields: &[SiteField],
        flags: &[String],
    ) -> Result<Changed, StoreError> {
        let before = self.list_fields()?;
        let mut fields = fields.to_vec();
        fields.sort_by_cached_key(|SiteField { field, .. }| {
            (field.name.to_lowercase(), field.id.clone())
        });
        let transaction = self.write()?;
        save_choices(&transaction, ALL, &fields)?;
        let mut changed = Changed::default();
        if self::flags(&transaction)? != flags {
            let loaded = fields_to_load(&transaction)?;
            save_choices(&transaction, FLAGS, &flags)?;
            for id in flags.iter().filter(|id| !loaded.contains(id)) {
                show_loaded_values(&transaction, id)?;
            }
            changed.issues = read_ids(&transaction, "SELECT id FROM issues", [])?;
            changed.lists = all_lists(&transaction)?;
        }
        transaction.commit()?;
        changed.projects = self.list_fields()? != before;
        Ok(changed)
    }

    /// Whether people can watch the issues of the site. Without that, no issue shows anything of it.
    pub fn has_watching(&self) -> Result<bool, StoreError> {
        has_watching(&self.db)
    }

    pub fn save_has_watching(&mut self, is_on: bool) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        let mut changed = Changed::default();
        if has_watching(&transaction)? != is_on {
            save_choices(&transaction, WATCHING, &is_on)?;
            if is_on {
                // Jira did not say anything about these while it was turned off, so the sync has
                // to load them once more.
                transaction.execute(
                    "UPDATE issues SET fields = json_remove(fields, '$.watching')
                     WHERE json_type(fields, '$.watching') = 'null'",
                    [],
                )?;
            }
            changed.issues = read_ids(&transaction, "SELECT id FROM issues", [])?;
            changed.lists = all_lists(&transaction)?;
        }
        transaction.commit()?;
        Ok(changed)
    }

    /// Shows a field in lists, or removes it. Issues whose page is loaded have it at once, the next
    /// sync loads the rest.
    pub fn choose_field(&mut self, id: &str, is_chosen: bool) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        let account = account(&transaction)?;
        let mut ids = chosen(&transaction)?;
        ids.retain(|known| known != id);
        if is_chosen {
            ids.push(id.to_owned());
        }
        save_setting(&transaction, &account, CHOSEN, &ids)?;
        let mut changed = Changed {
            projects: true,
            ..Default::default()
        };
        if kind_in_every_list(id).is_some() || flags(&transaction)?.iter().any(|flag| flag == id) {
            transaction.commit()?;
            return Ok(changed);
        }

        // Nobody keeps the value up to date while the field is not chosen.
        let path = path_of(id);
        transaction.execute(
            "UPDATE issues SET fields = json_remove(fields, ?1)
             WHERE json_type(fields, ?1) IS NOT NULL",
            [&path],
        )?;
        if is_chosen {
            show_loaded_values(&transaction, id)?;
            let all: Vec<SiteField> = choice(&transaction, ALL)?.unwrap_or_default();
            let site_field = all.into_iter().find(|site| site.field.id == id);
            // Jira would only say that the issues of all other projects do not have it.
            if let Some(project_id) = site_field.and_then(|site| site.project_id) {
                transaction.execute(
                    "UPDATE issues SET fields = json_set(fields, ?1, NULL)
                     WHERE fields ->> '$.project.id' != ?2",
                    [&path, &project_id],
                )?;
            }
            changed.lists = all_lists(&transaction)?;
        }
        transaction.commit()?;
        Ok(changed)
    }

    /// Only for the demo, whose issues are not loaded from anywhere.
    #[cfg(debug_assertions)]
    pub(crate) fn save_list_values(
        &mut self,
        field_id: &str,
        values: &[(String, Option<FieldValue>)],
    ) -> Result<(), StoreError> {
        let transaction = self.write()?;
        let path = path_of(field_id);
        for (issue_id, value) in values {
            transaction
                .prepare_cached(
                    "UPDATE issues SET fields = json_set(fields, ?2, json(?3)) WHERE id = ?1",
                )?
                .execute([issue_id, &path, &json(value)])?;
        }
        Ok(transaction.commit()?)
    }

    pub(crate) fn fields_to_load(&self) -> Result<Vec<String>, StoreError> {
        fields_to_load(&self.db)
    }
}

/// The IDs of the chosen fields that a list does not have anyway, and of those that flag an issue.
pub(super) fn fields_to_load(db: &Connection) -> Result<Vec<String>, StoreError> {
    let mut ids = chosen(db)?;
    ids.retain(|id| kind_in_every_list(id).is_none());
    for flag in flags(db)? {
        if !ids.contains(&flag) {
            ids.push(flag);
        }
    }
    Ok(ids)
}

/// The IDs of the fields that flag an issue. Empty until the sync has asked for all fields.
pub(super) fn flags(db: &Connection) -> Result<Vec<String>, StoreError> {
    Ok(choice(db, FLAGS)?.unwrap_or_default())
}

/// `false` until the sync has asked.
pub(super) fn has_watching(db: &Connection) -> Result<bool, StoreError> {
    Ok(choice(db, WATCHING)?.unwrap_or_default())
}

/// Gives the lists a field of all issues whose page is loaded.
fn show_loaded_values(db: &Connection, id: &str) -> Result<(), StoreError> {
    db.execute(
        "UPDATE issues SET fields = json_set(fields, ?1, json(coalesce(
            (SELECT filled.value -> '$.value' FROM json_each(content, '$.fields') AS filled
             WHERE filled.value ->> '$.id' = ?2), 'null')))
         FROM issue_details
         WHERE issue_id = issues.id AND fields IS NOT NULL
           AND details_ms >= updated_ms AND json_type(content, '$.fields') = 'array'",
        [&path_of(id), id],
    )?;
    Ok(())
}

fn chosen(db: &Connection) -> Result<Vec<String>, StoreError> {
    let ids = db
        .prepare_cached("SELECT value FROM settings JOIN sync USING (account) WHERE name = ?1")?
        .query_row([CHOSEN], |row| read_json(row, "value"))
        .optional()?;
    Ok(ids.unwrap_or_default())
}

/// Where the column `fields` has the value of this field.
pub(super) fn path_of(id: &str) -> String {
    format!("$.others.\"{id}\"")
}
