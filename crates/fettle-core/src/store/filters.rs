//! Filters that are saved in Jira, those that are saved in Fettle, and dashboards.

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::{
    Changed, Store, StoreError, json,
    lists::{account, remove_unused_issues, remove_unused_lists, remove_unused_queries},
    read_json, save_setting, setting,
};
use crate::{
    jira::filter::Filter,
    list::{FilterChoice, View},
};

/// The setting with all dashboards of the user.
const DASHBOARDS: &str = "dashboards";

impl Store {
    /// The user's favourites and the filters they have chosen, by name.
    pub fn filters(&self) -> Result<Vec<FilterChoice>, StoreError> {
        let mut query = self.db.prepare(
            "SELECT filters.* FROM filters JOIN sync USING (account) ORDER BY name COLLATE NOCASE",
        )?;
        let filters = query
            .query_map([], |row| {
                Ok(FilterChoice {
                    id: row.get("id")?,
                    name: row.get("name")?,
                    is_chosen: row.get("is_chosen")?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(filters)
    }

    /// Says which of the filters from a search in Jira the user has chosen.
    pub fn show_found_filters(&self, found: Vec<Filter>) -> Result<Vec<FilterChoice>, StoreError> {
        let known: HashMap<String, bool> = self
            .filters()?
            .into_iter()
            .map(|filter| (filter.id, filter.is_chosen))
            .collect();
        let choice = |Filter { id, name, .. }: Filter| FilterChoice {
            is_chosen: known.get(&id).copied().unwrap_or_default(),
            id,
            name,
        };
        Ok(found.into_iter().map(choice).collect())
    }

    /// Replaces the user's favourites. Chosen filters stay, even when they are no favourites.
    pub fn save_filters(&mut self, favourites: &[Filter]) -> Result<Changed, StoreError> {
        let before = self.filters()?;
        let transaction = self.write()?;
        let account = account(&transaction)?;
        let ids: Vec<&str> = favourites.iter().map(|filter| filter.id.as_str()).collect();
        transaction.execute(
            "DELETE FROM filters WHERE account = ?1 AND NOT is_chosen
             AND id NOT IN (SELECT value FROM json_each(?2))",
            [&account, &json(&ids)],
        )?;
        for Filter { id, name, .. } in favourites {
            transaction.execute(
                "INSERT INTO filters (account, id, name) VALUES (?1, ?2, ?3)
                 ON CONFLICT DO UPDATE SET name = excluded.name",
                [&account, id, name],
            )?;
        }
        transaction.commit()?;
        Ok(Changed {
            projects: self.filters()? != before,
            ..Default::default()
        })
    }

    pub(crate) fn rename_filter(&self, id: &str, name: &str) -> Result<Changed, StoreError> {
        let rows = self.db.execute(
            "UPDATE filters SET name = ?2
             WHERE id = ?1 AND name <> ?2 AND account = (SELECT account FROM sync)",
            [id, name],
        )?;
        Ok(Changed {
            projects: rows > 0,
            ..Default::default()
        })
    }

    /// Adds a filter to Fettle, or removes it with everything only it needs. It can come from a
    /// search in Jira, so its name may not be known yet.
    pub fn choose_filter(
        &mut self,
        id: &str,
        name: &str,
        is_chosen: bool,
    ) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        let account = account(&transaction)?;
        transaction.execute(
            "INSERT INTO filters (account, id, name, is_chosen) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT DO UPDATE SET is_chosen = excluded.is_chosen",
            params![account, id, name, is_chosen],
        )?;
        let mut changed = remove_unused_lists(&transaction, &account)?;
        changed.projects = true;
        transaction.commit()?;
        Ok(changed)
    }

    /// The filters that are saved in Fettle, by name.
    pub fn views(&self) -> Result<Vec<View>, StoreError> {
        let mut query = self.db.prepare(
            "SELECT views.* FROM views JOIN sync USING (account) ORDER BY name COLLATE NOCASE, id",
        )?;
        let views = query
            .query_map([], |row| {
                Ok(View {
                    id: row.get("id")?,
                    name: row.get("name")?,
                    view: read_json(row, "view")?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(views)
    }

    /// Saves a new filter, or replaces the one with this ID. Returns its ID and what had to leave.
    pub fn save_view(
        &mut self,
        id: Option<i64>,
        name: &str,
        view: &Value,
    ) -> Result<(i64, Changed), StoreError> {
        let transaction = self.write()?;
        let account = account(&transaction)?;
        let saved = match id {
            Some(id) => transaction
                .query_row(
                    "UPDATE views SET name = ?3, view = ?4 WHERE id = ?1 AND account = ?2
                     RETURNING id",
                    params![id, account, name, json(view)],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or(StoreError::UnknownView)?,
            None => transaction.query_row(
                "INSERT INTO views (account, name, view) VALUES (?1, ?2, ?3) RETURNING id",
                [&account, name, &json(view)],
                |row| row.get(0),
            )?,
        };
        let changed = forget_queries(&transaction, &account)?;
        transaction.commit()?;
        Ok((saved, changed))
    }

    pub fn delete_view(&mut self, id: i64) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        let account = account(&transaction)?;
        transaction.execute(
            "DELETE FROM views WHERE id = ?1 AND account = ?2",
            params![id, account],
        )?;
        let changed = forget_queries(&transaction, &account)?;
        transaction.commit()?;
        Ok(changed)
    }

    /// Every dashboard of the user. Only the window reads what is in there.
    pub fn dashboards(&self) -> Result<Option<Value>, StoreError> {
        setting(&self.db, &account(&self.db)?, DASHBOARDS)
    }

    /// Replaces all dashboards. The user can have switched to another account meanwhile, which must
    /// not get them.
    pub fn save_dashboards(&self, account: &str, dashboards: &Value) -> Result<(), StoreError> {
        save_setting(&self.db, account, DASHBOARDS, dashboards)
    }
}

/// One that is not saved any more can be one too many.
fn forget_queries(db: &Connection, account: &str) -> Result<Changed, StoreError> {
    let lists = remove_unused_queries(db, account)?;
    if lists.is_empty() {
        return Ok(Changed::default());
    }
    Ok(Changed {
        issues: remove_unused_issues(db, account)?,
        lists,
        ..Default::default()
    })
}
