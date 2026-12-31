//! Keeps projects, boards, releases and filters up to date, in small steps so that the user's
//! changes go out in between.

use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};

use futures_util::future::try_join_all;
use jiff::Timestamp;

use super::{
    SyncError, Syncer,
    load::{is_recent, updated_since},
    wait_for,
};
use crate::{
    issue::IssueDetails,
    jira::{
        JiraClient, JiraError, REQUESTS_AT_ONCE,
        board::{BoardEntry, BoardSetup, SprintEntry},
        filter::Filter,
        search::{Found, IDS_PER_REQUEST},
        unless_refused,
    },
    list::{Board, BoardKind, ListId, ListState, Sprint},
};

/// How often lists are checked that the user is not looking at.
pub(super) const HIDDEN_INTERVAL: Duration = Duration::from_secs(10 * 60);
/// Of a project, filter or release.
const MOST_IN_LIST: usize = 5000;
const MOST_ON_BOARD: usize = 1000;

/// Which lists are loaded when.
#[derive(Default)]
pub(super) struct Lists {
    /// The account of the latest sync. Lists are only loaded for this one.
    pub(super) account: Option<String>,
    /// Each round checks visible lists, retries pending choices and clears `forms_asked`.
    round_started: Option<Instant>,
    /// Projects, filters, fields, priorities and labels change rarely, so they come with every full sync.
    pub(super) needs_choices: bool,
    choices_tried: Option<Instant>,
    /// The inbox is loaded once in every round.
    needs_inbox: bool,
    pub(super) checked: HashMap<ListId, Instant>,
    /// These continue where they stopped, even if another list comes in between.
    loading: Vec<Loading>,
    /// The fields that the user has chosen for lists, as far as they have to be loaded.
    pub(super) fields: Vec<String>,
    /// Issues whose status changes were looked up in this round.
    forms_asked: HashSet<String>,
    /// Issues that were loaded for what their fields can contain, in any round.
    fields_asked: HashSet<String>,
}

/// A list whose IDs are saved, but not all of its issues.
struct Loading {
    list: ListId,
    /// The saved state. It is different when the user has removed the list meanwhile, even if they
    /// have added it again.
    previous: ListState,
    /// The state once everything is loaded.
    state: ListState,
    waiting: Vec<String>,
}

/// All issues of a list, without the issues themselves.
#[derive(Default)]
struct Contents {
    ids: Vec<String>,
    is_shortened: bool,
    /// Finds the issues of the list. `None` when a search cannot do that.
    jql: Option<String>,
}

impl Lists {
    pub(super) fn set_account(&mut self, account: &str) {
        if self.account.as_deref() != Some(account) {
            *self = Self {
                account: Some(account.to_owned()),
                round_started: self.round_started,
                needs_choices: true,
                needs_inbox: self.needs_inbox,
                ..Self::default()
            };
        }
    }

    fn is_due(&self, list: &ListId, state: &ListState, is_visible: bool) -> bool {
        // Like the boards of a project, these hardly change, and there can be hundreds of them.
        if !is_visible
            && matches!(list, ListId::Releases(_))
            && let (Some(synced), Some(full)) = (state.synced, state.fully_synced)
            && is_recent(synced, full, Timestamp::now())
        {
            return false;
        }
        match self.checked.get(list) {
            Some(_) if is_new(state) => true,
            Some(checked) if is_visible => Some(*checked) < self.round_started,
            Some(checked) => checked.elapsed() >= HIDDEN_INTERVAL,
            None => true,
        }
    }
}

/// Whether the list has never been loaded.
fn is_new(state: &ListState) -> bool {
    state.synced.is_none() && state.error.is_none()
}

impl Syncer {
    /// Makes `load_next` check the visible lists again.
    pub fn begin_round(&mut self) {
        self.lists.round_started = Some(Instant::now());
        self.lists.forms_asked.clear();
        self.lists.needs_inbox = true;
    }

    /// Loads the next part of the lists that are due, beginning with the visible ones. Returns
    /// `false` when everything is up to date. Only useful after a sync.
    pub async fn load_next(&mut self, visible: &[ListId]) -> Result<bool, SyncError> {
        // Keeps other Fettle processes from switching the account before the answers are saved.
        let _lock = wait_for(self.store.lock_sync()).await?;
        let saved = self.check_saved_account()?;
        if saved.is_none() || saved != self.lists.account {
            return Ok(false);
        }

        self.update_fields()?;
        let others = self.store.other_lists()?;
        let mut first = Vec::new();
        for list in visible {
            let is_known = match list {
                // It is not one of the others until it has been opened once.
                ListId::Board(id) => self.store.board(id)?.is_some(),
                ListId::Release(id) => self.store.release(id)?.is_some(),
                list => others.contains(list),
            };
            if is_known {
                first.push(list);
            }
        }
        self.lists
            .loading
            .retain(|loading| others.contains(&loading.list) || first.contains(&&loading.list));

        for list in &first {
            if self.load_part(list, true).await? {
                return Ok(true);
            }
        }
        if self.lists.needs_choices
            && (self.lists.choices_tried.is_none()
                || self.lists.choices_tried < self.lists.round_started)
        {
            self.load_choices().await?;
            return Ok(true);
        }
        // It has to know all fields for people, or it would miss the news about a new one.
        if self.lists.needs_inbox {
            self.lists.needs_inbox = false;
            self.update_inbox().await?;
            return Ok(true);
        }
        for list in others.iter().filter(|list| !first.contains(list)) {
            if self.load_part(list, false).await? {
                return Ok(true);
            }
        }
        self.load_forms().await
    }

    /// A field that the user has just chosen is missing in issues that nobody has changed.
    fn update_fields(&mut self) -> Result<(), SyncError> {
        let fields = self.store.fields_to_load()?;
        let lists = &mut self.lists;
        if fields.iter().any(|field| !lists.fields.contains(field)) {
            lists.checked.clear();
            lists.loading.clear();
        }
        lists.fields = fields;
        Ok(())
    }

    /// The rest goes on when Jira cannot answer this.
    async fn update_inbox(&mut self) -> Result<(), SyncError> {
        match self.load_inbox().await {
            Err(SyncError::Jira(error)) if concerns_only_the_request(&error) => {
                let state = ListState {
                    error: Some(error.to_string()),
                    ..self.store.list_state(&ListId::Inbox)?
                };
                self.changed
                    .extend(self.store.save_list_state(&ListId::Inbox, &state)?);
                Ok(())
            }
            result => result,
        }
    }

    /// Returns `false` when the list is up to date.
    async fn load_part(&mut self, list: &ListId, is_visible: bool) -> Result<bool, SyncError> {
        let state = self.store.list_state(list)?;
        self.lists
            .loading
            .retain(|loading| loading.list != *list || loading.previous == state);
        let mut loading = self.lists.loading.iter();
        let result = if let Some(index) = loading.position(|loading| loading.list == *list) {
            self.load_issues(index).await
        } else if !self.lists.is_due(list, &state, is_visible) {
            return Ok(false);
        } else if is_new(&state) && !state.is_loading && *list != ListId::Recent {
            // The window shows this before the first answer arrives.
            let state = ListState {
                is_loading: true,
                touched: Some(Timestamp::now()),
                ..state
            };
            self.changed
                .extend(self.store.save_list_state(list, &state)?);
            return Ok(true);
        } else {
            self.begin_list(list, &state).await
        };

        match result {
            Err(SyncError::Jira(error)) if concerns_only_the_request(&error) => {
                self.lists.loading.retain(|loading| loading.list != *list);
                self.lists.checked.insert(list.clone(), Instant::now());
                if self.store.list_state(list)? == state {
                    let state = ListState {
                        is_loading: false,
                        error: Some(error.to_string()),
                        ..state
                    };
                    self.changed
                        .extend(self.store.save_list_state(list, &state)?);
                }
                Ok(true)
            }
            result => result.map(|()| true),
        }
    }

    /// Finds out which issues belong to the list and which of them have to be loaded.
    async fn begin_list(&mut self, list: &ListId, previous: &ListState) -> Result<(), SyncError> {
        let checked = Instant::now();
        let started = Timestamp::now();
        let since = match (previous.synced, previous.fully_synced) {
            (Some(synced), Some(full)) if is_recent(synced, full, started) => {
                Some(updated_since(synced, started))
            }
            _ => None,
        };

        let mut boards = None;
        let mut statuses = None;
        let mut board = None;
        let mut filter = None;
        let mut releases = None;
        let contents = match list {
            ListId::Project(id) => {
                let needs_boards = since.is_none();
                let knows_statuses = self.store.knows_statuses(id)?;
                (boards, statuses) = tokio::try_join!(
                    async {
                        if !needs_boards {
                            return Ok(None);
                        }
                        // Without Jira Software there are no boards.
                        unless_refused(self.jira.boards(id).await)
                    },
                    async {
                        if knows_statuses && !needs_boards {
                            return Ok(None);
                        }
                        let found = unless_refused(self.jira.project_statuses(id).await)?;
                        // What is known stays. Otherwise the board has those of its issues, and
                        // Fettle does not ask again every minute.
                        Ok(found.or_else(|| (!knows_statuses).then(Vec::new)))
                    },
                )?;
                project_contents(&self.jira, id).await?
            }
            ListId::Board(id) => match board.insert(self.store.board(id)?) {
                Some(board) => board_contents(&self.jira, board).await?,
                None => return Ok(()),
            },
            ListId::Filter(id) => {
                filter_contents(&self.jira, filter.insert(self.jira.filter(id).await?)).await?
            }
            ListId::Releases(id) => {
                releases = Some((id, self.jira.releases(id).await?));
                Contents::default()
            }
            ListId::Release(id) => {
                ordered_list(&self.jira, format!("fixVersion = {id}"), "updated DESC").await?
            }
            _ => Contents {
                ids: self.store.list_ids(list)?,
                ..Default::default()
            },
        };
        let updated: Option<HashSet<String>> = match (&contents.jql, &since) {
            (Some(jql), Some(since)) => {
                let updated = self.jira.issue_ids(&format!("({jql}) AND {since}")).await?;
                Some(updated.into_iter().collect())
            }
            _ => None,
        };

        // The user may have removed the list during the requests.
        if self.store.list_state(list)? != *previous {
            return Ok(());
        }
        if let (ListId::Project(id), Some(boards)) = (list, boards) {
            self.save_boards(id, boards)?;
        }
        if let (ListId::Project(id), Some(statuses)) = (list, statuses) {
            self.changed
                .extend(self.store.save_statuses(id, &statuses)?);
        }
        if let Some(board) = board.flatten() {
            self.changed.extend(self.store.save_board(&board)?);
        }
        if let Some((project_id, releases)) = releases {
            self.changed
                .extend(self.store.save_releases(project_id, &releases)?);
        }
        if let Some(filter) = filter {
            self.changed
                .extend(self.store.rename_filter(&filter.id, &filter.name)?);
        }
        if *list != ListId::Recent {
            self.changed
                .extend(self.store.save_list(list, &contents.ids)?);
        }

        let with_transitions = matches!(list, ListId::Board(_));
        let fields = &self.lists.fields;
        let saved = self
            .store
            .complete_ids(&contents.ids, fields, with_transitions)?;
        let (known, mut waiting): (Vec<_>, Vec<_>) =
            contents.ids.into_iter().partition(|id| saved.contains(id));
        waiting.extend(known.into_iter().filter(|id| match &updated {
            Some(updated) => updated.contains(id),
            None => true,
        }));
        self.lists.checked.insert(list.clone(), checked);
        self.lists.loading.push(Loading {
            list: list.clone(),
            previous: previous.clone(),
            state: ListState {
                synced: Some(started),
                is_loading: false,
                error: None,
                is_shortened: contents.is_shortened,
                fully_synced: match since {
                    Some(_) => previous.fully_synced,
                    None => Some(started),
                },
                touched: previous.touched,
            },
            waiting,
        });
        Ok(())
    }

    /// Loads the next issues of a list.
    async fn load_issues(&mut self, index: usize) -> Result<(), SyncError> {
        let loading = &self.lists.loading[index];
        let with_transitions = matches!(loading.list, ListId::Board(_));
        let count = loading
            .waiting
            .len()
            .min(REQUESTS_AT_ONCE * IDS_PER_REQUEST);
        let ids = &loading.waiting[..count];
        let issues = load_blocks(&self.jira, ids, &self.lists.fields, with_transitions).await?;

        // The user may have removed the list during the requests.
        if self.store.list_state(&loading.list)? != loading.previous {
            self.lists.loading.remove(index);
            return Ok(());
        }
        if !issues.is_empty() {
            self.changed.extend(self.store.save_issues(&issues)?);
        }
        if loading.list == ListId::Recent {
            // The others know from a search which issues still exist.
            let missing = not_in(ids, &issues);
            if !missing.is_empty() {
                self.changed.extend(self.store.forget_opened(&missing)?);
            }
        }
        let loading = &mut self.lists.loading[index];
        loading.waiting.drain(..count);
        if loading.waiting.is_empty() {
            let Loading { list, state, .. } = self.lists.loading.remove(index);
            self.changed
                .extend(self.store.save_list_state(&list, &state)?);
        }
        Ok(())
    }

    fn save_boards(&mut self, project_id: &str, found: Vec<BoardEntry>) -> Result<(), SyncError> {
        let chosen: HashSet<String> = self
            .store
            .projects()?
            .into_iter()
            .filter(|choice| choice.is_chosen)
            .map(|choice| choice.project.id)
            .collect();
        let boards: Vec<Board> = found
            .into_iter()
            // A board can show several projects. It belongs to its own if the user has chosen it.
            .filter(|board| {
                let home = board.project_id.as_ref();
                home.is_none_or(|home| home == project_id || !chosen.contains(home))
            })
            .map(|board| Board {
                id: board.id,
                name: board.name,
                project_id: project_id.to_owned(),
                kind: board.kind,
                columns: None,
                sprints: Vec::new(),
                swimlanes: None,
            })
            .collect();
        self.changed
            .extend(self.store.save_boards(project_id, &boards)?);
        Ok(())
    }

    /// Loads what the user can choose from. What Jira refuses or cannot answer stays as it is.
    async fn load_choices(&mut self) -> Result<(), SyncError> {
        self.lists.choices_tried = Some(Instant::now());
        let mut has_failed = false;
        if let Some(projects) = unless_failed(self.jira.projects().await, &mut has_failed)? {
            self.changed.extend(self.store.save_projects(&projects)?);
        }
        if let Some(filters) = unless_failed(self.jira.favourite_filters().await, &mut has_failed)?
        {
            self.changed.extend(self.store.save_filters(&filters)?);
        }
        if let Some(priorities) = unless_failed(self.jira.priorities().await, &mut has_failed)? {
            self.store.save_priorities(&priorities)?;
        }
        if let Some(labels) = unless_failed(self.jira.labels().await, &mut has_failed)? {
            self.store.save_labels(&labels)?;
        }
        if let Some(fields) = unless_failed(self.jira.site_fields().await, &mut has_failed)? {
            let changed = self
                .store
                .save_site_fields(&fields.for_lists, &fields.flags)?;
            self.changed.extend(changed);
        }
        self.lists.needs_choices = has_failed;
        Ok(())
    }

    /// Looks up what the status changes of the user's issues require and what their fields can
    /// contain, so that changing them works offline.
    /// Returns `false` when there is nothing to look up.
    async fn load_forms(&mut self) -> Result<bool, SyncError> {
        let mut ids: Vec<_> = self.store.mine_with_unknown_forms()?;
        let asked = &self.lists.fields_asked;
        ids.extend(self.store.issues_with_unknown_fields(asked)?);
        let mut known = self.lists.forms_asked.clone();
        ids.retain(|id| known.insert(id.clone()));
        ids.truncate(REQUESTS_AT_ONCE);
        if ids.is_empty() {
            return Ok(false);
        }
        self.lists.forms_asked.extend(ids.iter().cloned());
        let jira = &self.jira;
        let requests = ids.iter().map(async |id| {
            // The next round tries again.
            unless_failed(jira.issue(id).await, &mut false)
        });
        let issues = try_join_all(requests).await?;
        let issues: Vec<IssueDetails> = issues.into_iter().flatten().collect();
        let loaded = issues.iter().map(|details| details.issue.id.clone());
        self.lists.fields_asked.extend(loaded);
        self.changed.extend(self.store.save_issues(&issues)?);
        Ok(true)
    }
}

/// Loads the settings of a board and finds its issues.
async fn board_contents(jira: &JiraClient, board: &mut Board) -> Result<Contents, JiraError> {
    let setup = jira.board_setup(&board.id).await?;
    let filter = &setup.filter;
    let scopes: Vec<(Option<SprintEntry>, String)> = match board.kind {
        BoardKind::Scrum => {
            let sprints = jira.active_sprints_of(&board.id).await?.into_iter();
            sprints
                .map(|sprint| {
                    let scope = format!("filter = {filter} AND sprint = {}", sprint.id);
                    (Some(sprint), scope)
                })
                .collect()
        }
        BoardKind::Kanban => {
            let sub_query = setup.sub_query.as_ref();
            let sub_query = sub_query.map_or(String::new(), |query| format!(" AND ({query})"));
            let scope = format!(
                "filter = {filter}{sub_query} \
                 AND (statusCategory != Done OR statusCategoryChangedDate >= -14d)"
            );
            vec![(None, scope)]
        }
    };

    let mut contents = Contents::default();
    let mut jql = Vec::new();
    board.sprints.clear();
    let swimlanes = async {
        match jira.swimlanes(&board.id).await {
            Err(error @ JiraError::RateLimited { .. }) => Err(error),
            // The board also works with those from before, and the next round tries again.
            result => Ok(result.ok()),
        }
    };
    let (cards, swimlanes) = tokio::try_join!(cards(jira, &setup, &scopes), swimlanes)?;
    if let Some(swimlanes) = swimlanes {
        board.swimlanes = swimlanes;
    }
    for ((sprint, scope), found) in scopes.into_iter().zip(cards) {
        contents.is_shortened |= found.is_shortened;
        if let Some(SprintEntry { id, name }) = sprint {
            board.sprints.push(Sprint {
                id,
                name,
                issue_ids: found.issues.clone(),
                is_shortened: found.is_shortened,
            });
        }
        contents.ids.extend(found.issues);
        jql.push(scope);
    }
    // Between two sprints there is nothing to search for.
    contents.jql = (!jql.is_empty()).then(|| jql.join(" OR "));
    board.columns = Some(setup.columns);
    Ok(contents)
}

async fn project_contents(jira: &JiraClient, id: &str) -> Result<Contents, JiraError> {
    let jql =
        format!("project = {id} AND (statusCategory != Done OR statusCategoryChangedDate >= -30d)");
    ordered_list(jira, jql, "updated DESC").await
}

async fn filter_contents(jira: &JiraClient, filter: &Filter) -> Result<Contents, JiraError> {
    let jql = format!("filter = {}", filter.id);
    let order = filter.order().unwrap_or("updated DESC");
    ordered_list(jira, jql, order).await
}

async fn ordered_list(jira: &JiraClient, jql: String, order: &str) -> Result<Contents, JiraError> {
    let found = jira
        .first_issue_ids(&format!("{jql} ORDER BY {order}"), Some(MOST_IN_LIST))
        .await?;
    Ok(Contents {
        ids: found.issues,
        is_shortened: found.is_shortened,
        jql: Some(jql),
    })
}

/// Keep Jira's rank order when the board fits. Otherwise give the other columns of every
/// sprint priority over the first column, where issues tend to pile up.
async fn cards(
    jira: &JiraClient,
    setup: &BoardSetup,
    scopes: &[(Option<SprintEntry>, String)],
) -> Result<Vec<Found<String>>, JiraError> {
    let columns: Vec<_> = setup
        .columns
        .iter()
        .filter(|column| !column.status_ids.is_empty())
        .map(|column| column.status_ids.join(","))
        .collect();
    let all = ranked_cards(jira, scopes, &[columns.join(",")]).await?;
    if columns.len() < 2 || !all.iter().any(|found| found.is_shortened) {
        return Ok(all);
    }
    let priority = [columns[1..].join(","), columns[0].clone()];
    ranked_cards(jira, scopes, &priority).await
}

async fn ranked_cards(
    jira: &JiraClient,
    scopes: &[(Option<SprintEntry>, String)],
    groups: &[String],
) -> Result<Vec<Found<String>>, JiraError> {
    let mut remaining = MOST_ON_BOARD;
    let mut cards: Vec<_> = scopes
        .iter()
        .map(|_| Found {
            issues: Vec::new(),
            is_shortened: false,
        })
        .collect();
    for statuses in groups.iter().filter(|statuses| !statuses.is_empty()) {
        for ((_, scope), cards) in scopes.iter().zip(&mut cards) {
            if cards.is_shortened {
                continue;
            }
            let jql = format!("({scope}) AND status in ({statuses}) ORDER BY Rank ASC");
            // Even at the limit, distinguish an empty sprint from one with omitted cards.
            let mut found = jira.first_issue_ids(&jql, Some(remaining.max(1))).await?;
            cards.is_shortened |= found.is_shortened || found.issues.len() > remaining;
            found.issues.truncate(remaining);
            remaining -= found.issues.len();
            cards.issues.extend(found.issues);
        }
    }
    Ok(cards)
}

/// `None` when Jira refuses the request or cannot answer it, which `has_failed` tells apart.
fn unless_failed<T>(
    result: Result<T, JiraError>,
    has_failed: &mut bool,
) -> Result<Option<T>, JiraError> {
    match unless_refused(result) {
        Err(error) if concerns_only_the_request(&error) => {
            *has_failed = true;
            Ok(None)
        }
        result => result,
    }
}

/// Whether other requests may still succeed.
pub(super) fn concerns_only_the_request(error: &JiraError) -> bool {
    !matches!(
        error,
        JiraError::LoginRejected | JiraError::RateLimited { .. } | JiraError::Unreachable { .. }
    )
}

/// Loads any number of issues with what a list shows, which includes the chosen `fields`.
pub(super) async fn load_blocks(
    jira: &JiraClient,
    ids: &[String],
    fields: &[String],
    with_transitions: bool,
) -> Result<Vec<IssueDetails>, JiraError> {
    let mut issues = Vec::new();
    for ids in ids.chunks(REQUESTS_AT_ONCE * IDS_PER_REQUEST) {
        let blocks = ids
            .chunks(IDS_PER_REQUEST)
            .map(|block| jira.list_issues(block, fields, with_transitions));
        issues.extend(try_join_all(blocks).await?.into_iter().flatten());
    }
    Ok(issues)
}

/// The IDs whose issues are missing.
pub(super) fn not_in<'a>(ids: &'a [String], issues: &[IssueDetails]) -> Vec<&'a String> {
    let found: HashSet<_> = issues.iter().map(|details| &details.issue.id).collect();
    ids.iter().filter(|id| !found.contains(id)).collect()
}
