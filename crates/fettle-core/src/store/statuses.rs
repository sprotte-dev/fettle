//! Every status that the user can meet, and the order the user wants to see them in.

use std::collections::BTreeMap;

use rusqlite::Connection;
use serde_json::Value;

use super::{Store, StoreError, lists::account, read_json, save_setting, setting};
use crate::{
    issue::{Status, StatusCategory},
    list::{Column, KnownStatus},
};

/// The setting with the order that the user has chosen.
const ORDER: &str = "statusOrder";

impl Store {
    /// The statuses of the chosen projects and of all saved issues, from open to done. In between,
    /// they are in the order of the boards from Jira, and those that are on no board by age.
    pub fn statuses(&self) -> Result<Vec<KnownStatus>, StoreError> {
        let Some(state) = self.sync_state()? else {
            return Ok(Vec::new());
        };
        // Those of the projects come first, because an issue can still have an old name.
        let statuses: Vec<Status> = self
            .db
            .prepare(
                "SELECT value AS status FROM projects, json_each(statuses)
                 WHERE account = ?1 AND is_chosen
                 UNION ALL SELECT * FROM (SELECT DISTINCT status FROM issues)
                 UNION ALL SELECT edit -> 'value' FROM changes
                 WHERE rejection IS NULL AND account = ?1 AND edit ->> 'field' = 'status'",
            )?
            .query_map([&state.account], |row| read_json(row, "status"))?
            .collect::<Result<_, _>>()?;
        let statuses = by_name(statuses.into_iter());

        let mut order = Vec::new();
        for columns in board_columns(&self.db)? {
            let ids = columns.iter().flat_map(|column| &column.status_ids);
            let path: Vec<usize> = ids
                .filter_map(|id| statuses.iter().position(|status| status.ids.contains(id)))
                .collect();
            merge(&mut order, &path);
        }
        merge(&mut order, &(0..statuses.len()).collect::<Vec<_>>());
        let mut ordered: Vec<KnownStatus> = order
            .into_iter()
            .map(|index| statuses[index].clone())
            .collect();
        ordered.sort_by_key(|status| status.stage);
        Ok(ordered)
    }

    /// The order that the user has chosen. Only the window reads what is in there.
    pub fn status_order(&self) -> Result<Option<Value>, StoreError> {
        setting(&self.db, &account(&self.db)?, ORDER)
    }

    /// The user can have switched to another account meanwhile, which must not get it.
    pub fn save_status_order(&self, account: &str, order: &Value) -> Result<(), StoreError> {
        save_setting(&self.db, account, ORDER, order)
    }
}

/// Puts statuses with the same name and category together, because every team-managed project has
/// its own. From open to done, the oldest first after the backlog.
pub(super) fn by_name(statuses: impl Iterator<Item = Status>) -> Vec<KnownStatus> {
    // An issue can still have the old name of a status, and the first one counts.
    let mut by_id = BTreeMap::new();
    for status in statuses {
        // Jira sends them in no order. The ID tells which one was created first, and that is
        // mostly the one that comes first in the workflow.
        let age = status.id.parse().unwrap_or(u64::MAX);
        by_id.entry((age, status.id.clone())).or_insert(status);
    }
    let mut known: Vec<KnownStatus> = Vec::new();
    for Status { id, name, category } in by_id.into_values() {
        let same = known
            .iter_mut()
            .find(|status| (status.category, &status.name) == (category, &name));
        match same {
            Some(status) => status.ids.push(id),
            None => known.push(KnownStatus {
                stage: stage_of(&name, category),
                name,
                category,
                ids: vec![id],
            }),
        }
    }
    known.sort_by_key(|status| (status.stage, !is_backlog(&status.name)));
    known
}

/// Jira has no category for a backlog, and some workflows count theirs as in progress.
fn stage_of(name: &str, category: StatusCategory) -> StatusCategory {
    match category {
        StatusCategory::InProgress if is_backlog(name) => StatusCategory::ToDo,
        _ => category,
    }
}

fn is_backlog(name: &str) -> bool {
    name.to_lowercase().contains("backlog")
}

/// The columns of every board that has been opened.
fn board_columns(db: &Connection) -> Result<Vec<Vec<Column>>, StoreError> {
    let columns = db
        .prepare("SELECT columns FROM boards WHERE columns IS NOT NULL ORDER BY name, id")?
        .query_map([], |row| read_json(row, "columns"))?
        .collect::<Result<_, _>>()?;
    Ok(columns)
}

/// Adds what is missing in `order`: right after the one before it in `path`, or before all others of
/// `path`.
fn merge(order: &mut Vec<usize>, path: &[usize]) {
    for (index, item) in path.iter().enumerate() {
        if order.contains(item) {
            continue;
        }
        let place = |other: &usize| order.iter().position(|item| item == other);
        let place = match index {
            0 => path.iter().filter_map(place).min(),
            _ => place(&path[index - 1]).map(|place| place + 1),
        };
        order.insert(place.unwrap_or(order.len()), *item);
    }
}
