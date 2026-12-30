//! Made-up releases of the kitchen in every state, and what Jira does with releases.

use jiff::{Timestamp, ToSpan, tz::Offset};

use super::fields;
use crate::{
    change::EntriesEdit,
    fields::{Choice, FIX_VERSIONS},
    issue::{Issue, IssueDetails, StatusCategory},
    list::{ListId, ListState, NewRelease, Release, ReleaseChange, ReleaseIssues},
    store::{Changed, Store, StoreError},
};

const KITCHEN: &str = "1";

/// The name is also the ID, like for all choices of the demo. The days are relative to today.
fn release(name: &str, description: &str, start: Option<i64>, date: Option<i64>) -> Release {
    let today = Offset::UTC.to_datetime(Timestamp::now()).date();
    let day = |days: i64| today.saturating_add(days.days());
    Release {
        id: name.into(),
        project_id: KITCHEN.into(),
        name: name.into(),
        description: description.into(),
        start: start.map(day),
        date: date.map(day),
        is_released: false,
        is_archived: false,
        issues: ReleaseIssues::default(),
    }
}

pub(super) fn fill(store: &mut Store, issues: &[IssueDetails]) -> Result<(), StoreError> {
    let releases = [
        Release {
            is_released: true,
            is_archived: true,
            ..release("Summer", "", Some(-200), Some(-150))
        },
        Release {
            is_released: true,
            ..release(
                "Autumn",
                "New mugs and a quieter fridge.",
                Some(-90),
                Some(-20),
            )
        },
        // Late.
        release("Hotfix", "The kettle has to whistle again.", None, Some(-2)),
        release(
            "Winter 2027",
            "Everything the kitchen needs for the cold months: a kettle that whistles, enough tea \
             and a mug rack that does not wobble.",
            Some(-19),
            Some(33),
        ),
        release("Spring 2027", "", None, None),
    ];
    for release in &releases {
        let is_in_release = |details: &&IssueDetails| {
            let number = details.issue.id.parse().unwrap_or_default();
            let filled = fields::filled(number, details.issue.updated);
            filled.iter().any(|filled| {
                filled.field.id == FIX_VERSIONS
                    && (filled.value.entries().iter()).any(|entry| entry.id == release.id)
            })
        };
        let ids = issues.iter().filter(is_in_release);
        let ids: Vec<_> = ids.map(|details| details.issue.id.clone()).collect();
        store.save_list(&ListId::Release(release.id.clone()), &ids)?;
    }
    save(store, KITCHEN, releases.into())?;
    // The tea shop has none yet.
    save(store, "2", Vec::new())?;
    Ok(())
}

pub fn create(
    store: &mut Store,
    project_id: &str,
    new: NewRelease,
) -> Result<(String, Changed), StoreError> {
    let id = format!("new-{}", Timestamp::now().as_millisecond());
    let mut releases = all(store, project_id)?;
    releases.push(Release {
        id: id.clone(),
        project_id: project_id.into(),
        start: new.start,
        date: new.date,
        ..release(&new.name, &new.description, None, None)
    });
    Ok((id, save(store, project_id, releases)?))
}

pub fn change(store: &mut Store, id: &str, change: ReleaseChange) -> Result<Changed, StoreError> {
    let Some(release) = store.release(id)? else {
        return Ok(Changed::default());
    };
    let mut changed = Changed::default();
    if let Some(other) = &change.move_open_to {
        let is_open = |issue: &Issue| issue.status.category != StatusCategory::Done;
        changed.extend(move_issues(store, id, Some(other), is_open)?);
    }
    let mut releases = all(store, &release.project_id)?;
    for release in releases.iter_mut().filter(|release| release.id == id) {
        let ReleaseChange {
            name,
            description,
            start,
            date,
            is_released,
            is_archived,
            move_open_to: _,
        } = change.clone();
        *release = Release {
            name: name.unwrap_or_else(|| release.name.clone()),
            description: description.unwrap_or_else(|| release.description.clone()),
            start: start.unwrap_or(release.start),
            date: date.unwrap_or(release.date),
            is_released: is_released.unwrap_or(release.is_released),
            is_archived: is_archived.unwrap_or(release.is_archived),
            ..release.clone()
        };
    }
    changed.extend(save(store, &release.project_id, releases)?);
    Ok(changed)
}

pub fn delete(store: &mut Store, id: &str, move_to: Option<&str>) -> Result<Changed, StoreError> {
    let Some(release) = store.release(id)? else {
        return Ok(Changed::default());
    };
    let mut changed = move_issues(store, id, move_to, |_| true)?;
    let mut releases = all(store, &release.project_id)?;
    releases.retain(|release| release.id != id);
    changed.extend(save(store, &release.project_id, releases)?);
    Ok(changed)
}

pub fn count_unresolved(store: &Store, id: &str) -> Result<u64, StoreError> {
    let issues = count(store, id)?;
    Ok(issues.to_do + issues.in_progress)
}

fn all(store: &Store, project_id: &str) -> Result<Vec<Release>, StoreError> {
    let mut projects = store.projects()?.into_iter();
    let project = projects.find(|choice| choice.project.id == project_id);
    Ok(project.map(|choice| choice.releases).unwrap_or_default())
}

/// Counts the issues again, like Jira does for every answer.
fn save(
    store: &mut Store,
    project_id: &str,
    mut releases: Vec<Release>,
) -> Result<Changed, StoreError> {
    let synced = ListState {
        synced: Some(Timestamp::now()),
        ..Default::default()
    };
    let mut changed = store.save_list_state(&ListId::Releases(project_id.into()), &synced)?;
    for release in &mut releases {
        let list = ListId::Release(release.id.clone());
        changed.extend(store.save_list_state(&list, &synced)?);
        release.issues = count(store, &release.id)?;
    }
    changed.extend(store.save_releases(project_id, &releases)?);
    Ok(changed)
}

fn count(store: &Store, id: &str) -> Result<ReleaseIssues, StoreError> {
    let mut count = ReleaseIssues::default();
    for issue in store.list(&ListId::Release(id.into()))?.issues {
        *match issue.status.category {
            StatusCategory::ToDo => &mut count.to_do,
            StatusCategory::InProgress => &mut count.in_progress,
            StatusCategory::Done => &mut count.done,
        } += 1;
    }
    Ok(count)
}

/// Takes issues out of a release and puts them into another one.
fn move_issues(
    store: &mut Store,
    from: &str,
    to: Option<&str>,
    is_moved: impl Fn(&Issue) -> bool,
) -> Result<Changed, StoreError> {
    let issues = store.list(&ListId::Release(from.into()))?.issues;
    let (moved, left): (Vec<_>, Vec<_>) = issues.into_iter().partition(is_moved);
    let ids =
        |issues: &[Issue]| -> Vec<String> { issues.iter().map(|issue| issue.id.clone()).collect() };
    let mut changed = Changed::default();
    let mut target = None;
    if let Some(to) = to {
        let list = ListId::Release(to.into());
        let mut all = store.list_ids(&list)?;
        all.extend(ids(&moved));
        changed.extend(store.save_list(&list, &all)?);
        target = store.release(to)?;
    }
    changed.extend(store.save_list(&ListId::Release(from.into()), &ids(&left))?);
    let choice = |release: Release| Choice {
        id: release.id,
        name: release.name,
    };
    let added: Vec<_> = target.map(choice).into_iter().collect();
    let removed: Vec<_> = store.release(from)?.map(choice).into_iter().collect();
    for issue in &moved {
        changed.extend(store.change_content("demo", &issue.id, |content| {
            let fields = content.as_mut().and_then(|content| content.fields.as_mut());
            let Some(fields) = fields else { return };
            let Some(index) = (fields.iter()).position(|filled| filled.field.id == FIX_VERSIONS)
            else {
                return;
            };
            let edit = EntriesEdit {
                field: fields[index].field.clone(),
                added: added.clone(),
                removed: removed.clone(),
            };
            match edit.apply_to(Some(&fields[index].value)) {
                Some(value) => fields[index].value = value,
                None => drop(fields.remove(index)),
            }
        })?);
    }
    Ok(changed)
}
