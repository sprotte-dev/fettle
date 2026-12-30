//! Made-up fields of all types. The two projects have different ones, like in a real Jira.

use std::collections::BTreeMap;

use jiff::{
    SignedDuration, Timestamp,
    civil::{Date, date},
};
use serde_json::json;

use super::{me, paragraph, people, project_of, status};
use crate::{
    fields::{
        Choice, DUE, Field, FieldOption, FieldTab, FieldType, FieldValue, FilledField, Form,
        FormField, Options, REPORTER, SiteField, sort,
    },
    issue::{Person, Project, StatusCategory},
};

/// The ID, name and type of every field, by name. Both reviewers exist at once: Jira allows it, and
/// only the ID tells them apart.
const KITCHEN: [(&str, &str, FieldType); 12] = [
    ("versions", "Affects versions", FieldType::Versions),
    ("components", "Components", FieldType::Components),
    ("environment", "Environment", FieldType::LongText),
    ("fixVersions", "Fix versions", FieldType::Versions),
    ("customfield_101", "QA engineer", FieldType::Person),
    ("customfield_102", "Reviewer", FieldType::People),
    ("customfield_103", "Rooms", FieldType::Choices),
    ("customfield_104", "Severity", FieldType::Choice),
    ("customfield_105", "Story points", FieldType::Number),
    ("timetracking", "Time tracking", FieldType::TimeTracking),
    ("customfield_106", "Test notes", FieldType::LongText),
    ("customfield_107", "Tested on", FieldType::DateTime),
];
const TEA: [(&str, &str, FieldType); 11] = [
    ("customfield_201", "Approver groups", FieldType::Groups),
    ("customfield_202", "Kind of tea", FieldType::Cascade),
    ("customfield_203", "Manual", FieldType::Url),
    ("customfield_204", "Order number", FieldType::Text),
    ("customfield_101", "QA engineer", FieldType::Person),
    ("customfield_102", "Reviewer", FieldType::People),
    ("customfield_205", "Reviewer", FieldType::Text),
    ("customfield_206", "Sprint", FieldType::Sprint),
    ("customfield_105", "Story points", FieldType::Number),
    ("customfield_207", "Tags", FieldType::Labels),
    ("customfield_208", "Target start", FieldType::Date),
];

/// Marks an impediment. Like in Jira, no form has it.
pub(super) const FLAG: &str = "customfield_303";

/// Reviewer and story points.
pub(super) const CHOSEN: [&str; 2] = ["customfield_102", "customfield_105"];

/// All that lists can show. Most of those that only one project has are limited to it.
pub(super) fn of_site() -> Vec<SiteField> {
    let own = [
        (REPORTER, "Reporter", FieldType::Person),
        ("parent", "Parent", FieldType::Choice),
        (DUE, "Due date", FieldType::Date),
    ];
    let is_shared = |id: &str| {
        let is_known =
            |fields: &[(&str, &str, FieldType)]| fields.iter().any(|field| field.0 == id);
        !id.starts_with("customfield") || is_known(&KITCHEN) && is_known(&TEA)
    };
    let of_project = |id: &str, project: &str| (!is_shared(id)).then(|| project.to_owned());
    let kitchen = KITCHEN
        .iter()
        .map(|field| (field, of_project(field.0, "1")));
    let tea = TEA.iter().filter(|field| !is_shared(field.0));
    let tea = tea.map(|field| (field, of_project(field.0, "2")));
    let own = own.iter().map(|field| (field, None));
    own.chain(kitchen)
        .chain(tea)
        .filter(|((_, _, kind), _)| kind.fits_lists())
        .map(|(&(id, name, kind), project_id)| SiteField {
            field: Field {
                id: id.into(),
                name: name.into(),
                kind,
            },
            project_id,
        })
        .collect()
}

fn all(project: &Project) -> impl Iterator<Item = Field> {
    let fields: &[_] = if project.key == "TEA" { &TEA } else { &KITCHEN };
    fields.iter().map(|&(id, name, kind)| Field {
        id: id.into(),
        name: name.into(),
        kind,
    })
}

pub(super) fn form(project: &Project) -> Form {
    let reporter = Field {
        id: REPORTER.into(),
        name: "Reporter".into(),
        kind: FieldType::Person,
    };
    let fields = all(project).chain([reporter]).map(|field| FormField {
        // Some projects also need a reporter.
        is_required: field.name == "Severity" || field.id == REPORTER && project.key == "TEA",
        field,
    });
    let options = all(project).filter_map(|field| Some((field.id.clone(), options(&field)?)));
    Form {
        fields: fields.collect(),
        can_edit: true,
        is_general: false,
        options: Some(options.collect()),
    }
}

/// Only the kitchen has more than one.
pub(super) fn tabs(project: &Project) -> Vec<FieldTab> {
    let tab = |name: &str, fields: &[&str]| FieldTab {
        name: name.into(),
        fields: fields.iter().map(|&id| id.into()).collect(),
    };
    let mut tabs = vec![tab("General", &["description"])];
    if project.key != "TEA" {
        let in_qa = ["customfield_101", "customfield_107", "customfield_106"];
        tabs.push(tab("QA", &in_qa));
        tabs.push(tab("Release", &["fixVersions", "versions"]));
    }
    tabs
}

/// What a new issue of this type can have. Only bugs need a severity.
pub(super) fn for_new(project: &Project, kind: &str) -> (Vec<FormField>, Options) {
    let form = form(project);
    let due = FormField {
        field: Field::due("Due date".into()),
        is_required: false,
    };
    let fields = form.fields.into_iter().chain([due]);
    // Whoever creates an issue is its reporter.
    let mut fields: Vec<_> = fields.filter(|form| form.field.id != REPORTER).collect();
    for field in &mut fields {
        field.is_required &= kind == "Bug";
    }
    (fields, form.options.unwrap_or_default())
}

/// What Jira would fill in: a severity where nobody has to choose one, and a text for bugs.
pub(super) fn defaults(fields: &[FormField], kind: &str) -> BTreeMap<String, FieldValue> {
    let default = |field: &FormField| match field.field.name.as_str() {
        "Severity" if !field.is_required => Some(FieldValue::Choices(vec![choice("Harmless")])),
        "Test notes" if kind == "Bug" => Some(FieldValue::LongText(json!({
            "type": "doc", "version": 1, "content": [
                paragraph("Tested with cold water and with hot water."),
            ],
        }))),
        _ => None,
    };
    fields
        .iter()
        .filter_map(|field| Some((field.field.id.clone(), default(field)?)))
        .collect()
}

/// What a review requires. For some issues, one of the fields belongs to another app.
pub(super) fn for_review(number: usize) -> Vec<FormField> {
    let mut fields = match number % 3 {
        0 => form(&project_of(number)).fields,
        _ => Vec::new(),
    };
    fields.retain(|FormField { field, .. }| {
        let (id, name) = (field.id.as_str(), field.name.as_str());
        id == "customfield_102" || ["Fix versions", "Test notes", "Target start"].contains(&name)
    });
    if number.is_multiple_of(15) {
        let field = Field {
            id: "customfield_302".into(),
            name: "Checklist".into(),
            kind: FieldType::Other,
        };
        fields.push(FormField {
            field,
            is_required: false,
        });
    }
    for field in &mut fields {
        field.is_required = true;
    }
    fields
}

/// What someone can fill in for a status, but does not have to.
pub(super) fn optional(number: usize, status_id: &str) -> Vec<FormField> {
    let names: &[&str] = match status_id {
        "2" => &["Story points", "Target start"],
        "3" => &["Environment", "QA engineer", "Tested on"],
        "4" => &["Fix versions", "Tags"],
        _ => &[],
    };
    let mut fields = form(&project_of(number)).fields;
    fields.retain(|form| names.contains(&form.field.name.as_str()));
    fields
}

/// The due date has its own place in an issue.
pub(super) fn split_due(fields: Vec<FilledField>) -> (Option<Date>, Vec<FilledField>) {
    let (due, mut others): (Vec<_>, Vec<_>) = fields
        .into_iter()
        .partition(|filled| filled.field.id == DUE);
    sort(&mut others);
    let due = due.first().and_then(|due| match due.value {
        FieldValue::Date(date) => Some(date),
        _ => None,
    });
    (due, others)
}

/// Also those that Jira would only find in a search.
fn options(field: &Field) -> Option<Vec<FieldOption>> {
    let names: &[&str] = match field.name.as_str() {
        "Affects versions" | "Fix versions" => &["Autumn", "Hotfix", "Winter 2027", "Spring 2027"],
        "Components" => &["Cupboard", "Fridge", "Sink", "Stove", "Table"],
        "Rooms" => &["Kitchen", "Living room", "Tea room"],
        "Severity" => &["Harmless", "Annoying", "Critical"],
        "Approver groups" => &["Kitchen team", "Tea tasters"],
        "Kind of tea" => &["Black tea", "Green tea", "Herbal tea"],
        "Sprint" => &["Earl Grey", "Darjeeling", "Oolong"],
        "Tags" => &["loose", "organic", "strong"],
        _ => return None,
    };
    let below = |name: &str| -> &[&str] {
        match name {
            "Black tea" => &["Assam", "Ceylon"],
            "Green tea" => &["Matcha", "Sencha"],
            _ => &[],
        }
    };
    let options = names.iter().map(|name| FieldOption {
        choice: choice(name),
        below: below(name).iter().map(|name| choice(name)).collect(),
        is_released: (field.kind == FieldType::Versions).then_some(*name == "Autumn"),
    });
    Some(options.collect())
}

fn choice(name: &str) -> Choice {
    Choice {
        id: name.into(),
        name: name.into(),
    }
}

pub(super) fn filled(number: usize, updated: Timestamp) -> Vec<FilledField> {
    let mut filled: Vec<_> = all(&project_of(number))
        .filter_map(|field| {
            let value = value(&field, number, updated)?;
            Some(FilledField { field, value })
        })
        .collect();
    let read_only = |id: &str, name: &str, value| FilledField {
        field: Field {
            id: id.into(),
            name: name.into(),
            kind: FieldType::Other,
        },
        value,
    };
    if number.is_multiple_of(2) {
        let end = updated + SignedDuration::from_hours(72);
        filled.push(read_only(
            "customfield_301",
            "Time to resolution",
            FieldValue::Time(end),
        ));
    } else if number % 3 == 1 {
        filled.push(read_only(
            "customfield_302",
            "Affected devices",
            FieldValue::Unreadable,
        ));
    }
    if number % 9 == 4 {
        filled.push(FilledField {
            field: Field {
                id: FLAG.into(),
                name: "Flagged".into(),
                kind: FieldType::Choices,
            },
            value: FieldValue::Choices(vec![choice("Impediment")]),
        });
    }
    sort(&mut filled);
    filled
}

fn value(field: &Field, number: usize, updated: Timestamp) -> Option<FieldValue> {
    // Every issue leaves some fields empty, except for the first one.
    let is_filled = |rest: usize| number == 1 || number % 3 != rest;
    let choices =
        |names: &[&str]| FieldValue::Choices(names.iter().map(|name| choice(name)).collect());
    let person = |index: usize| -> Person {
        match index % 4 {
            3 => me(),
            index => people()[index].clone(),
        }
    };
    let is_done = status(number).category == StatusCategory::Done;
    let value = match (field.id.as_str(), field.kind) {
        ("customfield_101", _) => FieldValue::People(vec![person(number / 2)]),
        ("customfield_102", _) if number.is_multiple_of(4) || number == 1 => {
            FieldValue::People(vec![person(number), person(number + 2)])
        }
        ("customfield_102", _) => FieldValue::People(vec![person(number + 2)]),
        ("customfield_205", _) if is_filled(0) => FieldValue::Text("Whoever has time".into()),
        ("components", _) if is_filled(1) => choices(&["Cupboard", "Stove"]),
        ("versions", _) if number == 1 => choices(&["Autumn"]),
        ("fixVersions", _) if number % 3 == 2 && is_done => {
            choices(&[["Summer", "Autumn"][number / 6 % 2]])
        }
        ("fixVersions", _) if number % 37 == 21 => choices(&["Hotfix"]),
        ("fixVersions", _) if number < 160 && is_filled(2) => choices(&["Winter 2027"]),
        ("customfield_103", _) if is_filled(0) => choices(&["Kitchen", "Tea room"]),
        ("customfield_104", _) => choices(&[["Harmless", "Annoying", "Critical"][number % 3]]),
        (_, FieldType::Number) if is_filled(1) => {
            FieldValue::Number([1, 2, 3, 5, 8][number % 5].into())
        }
        (_, FieldType::TimeTracking) if is_filled(2) => FieldValue::TimeTracking {
            estimate: Some("2d".into()),
            remaining: Some("1d 4h".into()),
            spent: Some("4h".into()),
        },
        ("customfield_106", _) if is_filled(2) => FieldValue::LongText(json!({
            "type": "doc", "version": 1, "content": [
                paragraph("Fill it with cold water and wait for the whistle."),
                { "type": "bulletList", "content": [
                    { "type": "listItem", "content": [paragraph("With the lid closed")] },
                    { "type": "listItem", "content": [paragraph("With the lid open")] },
                ] },
            ],
        })),
        (_, FieldType::DateTime) if is_filled(0) => {
            FieldValue::Time(updated - SignedDuration::from_hours(5))
        }
        (_, FieldType::Groups) if is_filled(1) => choices(&["Tea tasters"]),
        (_, FieldType::Cascade) if is_filled(2) => choices(&["Green tea", "Sencha"]),
        (_, FieldType::Url) if is_filled(0) => {
            FieldValue::Url("https://example.com/manuals/teapot".into())
        }
        ("customfield_204", _) if is_filled(1) => FieldValue::Text(format!("T-{:05}", number * 7)),
        (_, FieldType::Sprint) if number < 120 => {
            choices(&[["Earl Grey", "Darjeeling"][number / 2 % 2]])
        }
        (_, FieldType::Labels) if is_filled(2) => choices(&["loose", "organic"]),
        (_, FieldType::Date) if is_filled(0) => {
            FieldValue::Date(date(2027, 1, (number % 28 + 1) as i8))
        }
        _ => return None,
    };
    Some(value)
}
