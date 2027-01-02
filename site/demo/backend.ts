// Answers the interface like Rust does, but keeps everything in memory and never uses the network.
import type { Channel } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type {
  Board,
  Choice,
  Comment,
  CreateField,
  CreateForm,
  Dashboard,
  Draft,
  Edit,
  Field,
  FilterChoice,
  FilterView,
  InboxItem,
  Issue,
  IssueDetails,
  IssueEdit,
  KnownStatus,
  ListField,
  ListId,
  ListState,
  NewIssue,
  NewRelease,
  RejectedChange,
  ReleaseChange,
  SavedFilter,
  Session,
  SyncStatus,
  WebLink,
} from "../../src/backend";
import { countIssues } from "../../src/releases/release";
import { listKey } from "../../src/shared/saved";
import { valueAfter, withValue } from "../../src/shared/filled";
import {
  COMPONENT_OPTIONS,
  FIX_VERSIONS,
  FLAG,
  formOf,
  BOARDS,
  DASHBOARDS,
  detailsOf,
  historyOf,
  ISSUES,
  KINDS,
  LABELS,
  LINK_TYPES,
  LIST_FIELDS,
  LISTS,
  ME,
  NEWS,
  PEOPLE,
  PRIORITIES,
  PROJECTS,
  RELEASES,
  RIGHTS,
  STATUSES,
} from "./data";

type EntriesEdit = Extract<Edit, { field: "entries" }>["value"];

/** How long a change needs to reach the made-up Jira. */
const SENDING = 900;

const SESSION: Session = {
  account: "demo",
  user: ME,
  login: "demo",
  site: "https://example.atlassian.net",
  email: null,
  tokenExpires: null,
  isRejected: false,
};

let issues: IssueDetails[] = ISSUES.map(detailsOf);
const lists: Record<string, string[]> = { ...LISTS };
const chosen = new Set(PROJECTS.map(({ id }) => id));
let listFields: ListField[] = LIST_FIELDS;
const drafts: Record<string, Draft> = {};
const savedFilters: SavedFilter[] = [
  {
    id: 1,
    name: "Bugs in the kettle",
    view: {
      list: { kind: "project", id: "2" },
      filter: {
        text: "",
        status: [],
        assignee: [],
        priority: [],
        type: ["Bug"],
        label: [],
        others: {},
      },
      arrangement: { sort: "priority", group: "status" },
      names: {},
    },
  },
];
let releases = RELEASES;
let news = NEWS;
let dashboards = DASHBOARDS;
let jiraFilters: FilterChoice[] = [{ id: "1", name: "Most urgent", isChosen: true }];
let statusOrder: KnownStatus[] | null = null;
let unfinished: unknown = null;
let status: SyncStatus = { lastSync: new Date().toISOString(), error: null };
let waiting = 0;
let rejected: RejectedChange[] = [];
let isOffline = false;

const byId = (id: string) => issues.find((issue) => issue.id === id);

/** With the other issues on its page as they are now. */
function readIssue(id: string): IssueDetails | null {
  const issue = byId(id);
  if (!issue?.content) return issue ?? null;
  const links = issue.content.links.map((link) => ({ ...link, issue: byId(link.issue.id)! }));
  const subtasks = issues.filter(({ parent, kind }) => parent?.id === id && kind?.isSubtask);
  return { ...issue, content: { ...issue.content, links, subtasks } };
}

/** Both issues show the link, each from its own side. */
function link(typeId: string, from: string, to: string) {
  const type = LINK_TYPES.find(({ id }) => id === typeId)!;
  const id = `link ${Date.now()}`;
  const add = (own: string, relation: string, other: string) => {
    const { content } = byId(own)!;
    const links = [...content!.links, { id, relation, issue: byId(other)! }];
    change(own, { content: { ...content!, links } });
  };
  add(from, type.outward, to);
  add(to, type.inward, from);
}

function unlink(linkId: string, ids: string[]) {
  for (const id of ids) {
    const content = byId(id)?.content;
    const links = content?.links.filter((link) => link.id !== linkId);
    if (content && links) change(id, { content: { ...content, links } });
  }
}

function change(id: string, update: Partial<IssueDetails>) {
  issues = issues.map((issue) => (issue.id === id ? { ...issue, ...update } : issue));
}

const tellAbout = (ids: string[]) =>
  emit("sync", {
    status,
    changed: {
      issues: ids,
      lists: [{ kind: "mine" }, ...Object.keys(lists).map(toList)],
      projects: false,
    },
  });

function toList(key: string): ListId {
  // A query can contain more colons.
  const [kind, id] = key.split(/:(.*)/s);
  return (id === undefined ? { kind } : { kind, id }) as ListId;
}

const stateOf = (): ListState => ({
  synced: status.lastSync,
  isLoading: false,
  error: null,
  isShortened: false,
});

function read(list: ListId) {
  const byUpdate = (a: Issue, b: Issue) => b.updated.localeCompare(a.updated);
  if (list.kind === "mine") return issues.filter(({ isMine }) => isMine).sort(byUpdate);
  const ids = lists[listKey(list)];
  // The issues may have changed since `check_query` allowed the query.
  if (list.kind === "query") return ids ? findByQuery(list.id).sort(byUpdate) : [];
  const found = (ids ?? []).flatMap((id) => byId(id) ?? []);
  return list.kind === "board" || list.kind === "recent" ? found : found.sort(byUpdate);
}

/** One row per issue, the latest first. */
function readInbox(): InboxItem[] {
  const latest = ({ events }: InboxItem) => events.at(-1)!.created;
  return issues
    .map((issue) => ({
      issue,
      events: news.filter(([id]) => id === issue.id).map(([, event]) => event),
    }))
    .filter(({ events }) => events.length > 0)
    .sort((a, b) => latest(b).localeCompare(latest(a)));
}

/** Sends what is waiting, unless there is no connection. */
function send() {
  if (isOffline) return;
  setTimeout(() => {
    if (isOffline || waiting === 0) return;
    waiting = 0;
    status = { lastSync: new Date().toISOString(), error: null };
    const sent = issues.filter(({ comments }) => comments.some(({ isWaiting }) => isWaiting));
    issues = issues.map((issue) => ({
      ...issue,
      comments: issue.comments.map((comment) => ({ ...comment, isWaiting: false })),
    }));
    void tellAbout(sent.map(({ id }) => id));
  }, SENDING);
}

function save(id: string, edit: Edit) {
  const issue = byId(id);
  if (!issue) throw "The issue is not saved any more.";
  const updated = new Date().toISOString();
  waiting += 1;
  if (edit.field === "comment") {
    const comment: Comment = {
      id: `new ${updated}`,
      parentId: edit.value.parentId ?? null,
      author: ME,
      created: updated,
      updated,
      body: edit.value.body,
      isWaiting: true,
      isInternal: false,
    };
    change(id, { comments: [...issue.comments, comment], commentCount: issue.commentCount + 1 });
  } else if (edit.field === "commentText") {
    const { id: changed, body } = edit.value;
    const comments = issue.comments.flatMap((comment) =>
      comment.id !== changed ? comment : body ? { ...comment, body, updated } : [],
    );
    change(id, { comments, commentCount: comments.length });
  } else if (edit.field === "labels") {
    const { added, removed } = edit.value;
    const labels = issue.labels.filter((label) => !removed.includes(label));
    change(id, { labels: [...labels, ...added] });
  } else if (edit.field === "watching") {
    const { count } = issue.watching!;
    change(id, { watching: { isWatching: edit.value, count: count + (edit.value ? 1 : -1) } });
  } else if (edit.field === "entries" && edit.value.id === FLAG.id) {
    const isFlagged = edit.value.added.length > 0;
    change(id, { isFlagged, impediment: isFlagged });
  } else if (edit.field === "entries") {
    changeEntries(issue, edit.value);
  } else if (edit.field === "field") {
    // Only the reporter, see `formOf`.
    const { value } = edit.value;
    change(id, { reporter: value?.kind === "people" ? value.content[0] : null });
  } else {
    change(id, { [edit.field]: edit.value });
    if (edit.field === "assignee") change(id, { isMine: edit.value?.id === ME.id });
  }
  send();
}

/** Only releases and components. */
function changeEntries(issue: IssueDetails, edit: EntriesEdit) {
  const { content } = issue;
  if (!content) return;
  const fields = content.fields ?? [];
  const value = valueAfter({ field: "entries", value: edit }, fields, edit, issue);
  change(issue.id, { content: { ...content, fields: withValue(fields, edit, value) } });
  if (edit.type !== "versions") return;
  const without = ({ id }: Choice) =>
    (lists[`release:${id}`] ?? []).filter((other) => other !== issue.id);
  for (const release of edit.removed) lists[`release:${release.id}`] = without(release);
  for (const release of edit.added)
    lists[`release:${release.id}`] = [...without(release), issue.id];
}

/** The value of a field that no list shows comes from the details. */
const rowsOf = (ids: string[], fieldId: string | undefined) =>
  issues
    .filter(({ id }) => ids.includes(id))
    .map((issue) => {
      if (!fieldId) return issue;
      const field = issue.content?.fields?.find(({ id }) => id === fieldId);
      return { ...issue, others: { ...issue.others, [fieldId]: field?.value ?? null } };
    });

const search = (query: string, among = issues) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return among.filter(({ key, summary }) =>
    words.every((word) => `${key} ${summary}`.toLowerCase().includes(word)),
  );
};

const VALUES: Record<string, (issue: Issue) => string | undefined> = {
  project: ({ project }) => project?.key,
  type: ({ kind }) => kind?.name,
  status: ({ status }) => status.name,
  priority: ({ priority }) => priority?.name,
  assignee: ({ assignee }) => assignee?.name,
};

/** Only knows conditions like `project = KTL AND type = Bug`, and no order. */
function findByQuery(jql: string) {
  const [found, order] = jql.split(/\s+ORDER\s+BY\s/i);
  const conditions = found.split(/\s+AND\s+/i).map((condition) => {
    const [, field = "", value = ""] = /^\s*(\w+)\s*=\s*"?([^"]+?)"?\s*$/.exec(condition) ?? [];
    const wanted = (value === "currentUser()" ? ME.name : value).toLowerCase();
    const valueOf = VALUES[field.toLowerCase()];
    if (!valueOf || order)
      throw 'This demo only understands queries like "project = KTL AND type = Bug".';
    return (issue: Issue) => valueOf(issue)?.toLowerCase() === wanted;
  });
  return issues.filter((issue) => conditions.every((matches) => matches(issue)));
}

const findBoard = (list: ListId) =>
  BOARDS.find((board) => list.kind === "board" && board.id === list.id) ?? null;

/** Every project can be a board with one column per status. */
function projectBoard(id: string): Board | null {
  const project = PROJECTS.find((project) => project.id === id);
  if (!project) return null;
  const columns = Object.values(STATUSES).map(({ id, name }) => ({ name, statusIds: [id] }));
  return {
    id,
    name: project.name,
    projectId: id,
    kind: "kanban",
    columns,
    sprints: [],
    swimlanes: null,
  };
}

function create({ project, kind, ...fields }: NewIssue) {
  const numbers = issues.flatMap(({ key }) =>
    key.startsWith(`${project.key}-`) ? Number(key.split("-")[1]) : [],
  );
  const id = String(issues.length + 1);
  const key = `${project.key}-${Math.max(...numbers) + 1}`;
  const now = new Date().toISOString();
  issues = [
    {
      id,
      key,
      summary: fields.summary,
      description: fields.description,
      assignee: fields.assignee,
      priority: fields.priority ?? PRIORITIES[2],
      labels: fields.labels,
      parent: fields.parent,
      status: STATUSES.todo,
      updated: now,
      created: now,
      isMine: fields.assignee?.id === ME.id,
      isFlagged: false,
      impediment: false,
      kind,
      due: null,
      reporter: ME,
      creator: ME,
      project,
      isComplete: true,
      hasCustomers: false,
      watching: { isWatching: true, count: 1 },
      others: {},
      detailsFrom: now,
      transitions: issues[0].transitions,
      comments: [],
      commentCount: 0,
      content: {
        attachments: [],
        links: [],
        webLinks: [],
        subtasks: [],
        fields: [],
        form: formOf(project.id),
        rights: RIGHTS,
        deletable: "all",
      },
      ownComments: { userId: ME.id, ...RIGHTS, edits: [] },
      tabs: null,
    },
    ...issues,
  ];
  for (const list of [`project:${project.id}`, `board:${project.id}`]) {
    if (lists[list]) lists[list] = [id, ...lists[list]];
  }
  const [sprint] = BOARDS.find(({ id }) => id === project.id)?.sprints ?? [];
  sprint?.issueIds.unshift(id);
  unfinished = null;
  void tellAbout([id]);
  return { result: "created", key, id };
}

const isOpen = (id: string) => byId(id)?.status.category !== "done";

function moveIssues(from: string, to: string | undefined, isMoved: (id: string) => boolean) {
  const entries = (id: string | undefined) => releases.filter((release) => release.id === id);
  const edit = { ...FIX_VERSIONS, removed: entries(from), added: entries(to) };
  for (const id of (lists[`release:${from}`] ?? []).filter(isMoved)) changeEntries(byId(id)!, edit);
}

const IMPEDIMENT: Choice = { id: "1", name: "Impediment" };

const optionsOf = (fieldId: string) =>
  fieldId === FIX_VERSIONS.id
    ? releases.map(({ id, name, isReleased }) => ({ id, name, isReleased }))
    : COMPONENT_OPTIONS;

const tellAboutReleases = () =>
  emit("sync", {
    status,
    changed: { issues: [], lists: Object.keys(lists).map(toList), projects: true },
  });

const NEW_FIELDS: CreateField[] = [
  "summary",
  "description",
  "assignee",
  "priority",
  "labels",
  "parent",
];
const FORM: CreateForm = {
  fields: NEW_FIELDS,
  required: ["summary"],
  priorities: PRIORITIES,
  others: [],
  defaults: {},
  unsupported: [],
  needsReporter: false,
  hasCustomers: false,
};
const LEVELS: Record<string, number> = { Epic: 1, Subtask: -1 };
const TYPES = KINDS.map((kind) => ({ ...kind, level: LEVELS[kind.name] ?? 0 }));
let explaining: ReturnType<typeof setTimeout> | undefined;

/** Says it for a moment in the line above the app. */
function explain(text: string) {
  const line = document.querySelector<HTMLElement>(".about-demo")!;
  line.dataset.notice = "";
  line.querySelector("[role=status]")!.textContent = text;
  clearTimeout(explaining);
  explaining = setTimeout(() => {
    delete line.dataset.notice;
    line.querySelector("[role=status]")!.textContent = "";
  }, 6000);
}

const NO_FILES = "The demo cannot open, save or attach files. Fettle can.";
const NO_LOGIN = "The demo has no login.";
const NEEDS_CONNECTION =
  "Could not reach example.atlassian.net. Check your internet connection and the site address.";

/** From `Cargo.toml`, see the configuration of the build. */
declare const VERSION: string;

type Payload = Record<string, string> & {
  edit: Edit;
  list: ListId;
  draft: Draft | null;
  isChosen: boolean;
  view: FilterView;
  issue: NewIssue;
  ids: string[];
  isRead: boolean;
  isFlagged: boolean;
  dashboards: Dashboard[];
  order: KnownStatus[];
  onProgress: Channel<number>;
  release: NewRelease;
  change: ReleaseChange;
  edits: IssueEdit[];
};

function answer(command: string, payload: Payload): unknown {
  const { id, query, list, field } = payload;
  if ("account" in payload && payload.account !== SESSION.account) {
    throw "This belongs to another Jira account.";
  }
  switch (command) {
    case "read_session":
      return SESSION;
    case "sync_status":
      return status;
    case "read_list":
      return { issues: read(list), state: stateOf() };
    case "read_inbox":
      return readInbox();
    case "mark_events":
      news = news.map(([id, event]) => [
        id,
        payload.ids.includes(event.id) ? { ...event, isRead: payload.isRead } : event,
      ]);
      return emit("sync", {
        status,
        changed: { issues: [], lists: [{ kind: "inbox" }], projects: false },
      });
    case "read_dashboards":
      return dashboards;
    case "save_dashboards":
      dashboards = payload.dashboards;
      return;
    case "list_statuses":
      return Object.values(STATUSES).map(({ id, ...status }) => ({
        ...status,
        stage: status.category,
        ids: [id],
      }));
    case "read_status_order":
      return statusOrder;
    case "save_status_order":
      statusOrder = payload.order;
      return;
    case "list_states":
      return Object.keys(lists).map((key) => [toList(key), stateOf()]);
    case "list_projects":
      return PROJECTS.map((project) => ({
        ...project,
        isChosen: chosen.has(project.id),
        boards: BOARDS.filter(({ projectId }) => projectId === project.id),
        releases: releases
          .filter(({ projectId }) => projectId === project.id)
          .map((release) => ({
            ...release,
            issues: countIssues(read({ kind: "release", id: release.id })),
          })),
      }));
    case "create_release": {
      if (isOffline) throw NEEDS_CONNECTION;
      const newId = `release ${Date.now()}`;
      const { release, projectId } = payload;
      const added = { ...RELEASES[0], isReleased: false, ...release, id: newId, projectId };
      releases = [...releases, added];
      lists[`release:${newId}`] = [];
      return tellAboutReleases();
    }
    case "change_release": {
      if (isOffline) throw NEEDS_CONNECTION;
      const { moveOpenTo, ...changed } = payload.change;
      if (moveOpenTo) moveIssues(id, moveOpenTo, isOpen);
      releases = releases.map((release) =>
        release.id === id ? { ...release, ...changed } : release,
      );
      return tellAboutReleases();
    }
    case "delete_release":
      if (isOffline) throw NEEDS_CONNECTION;
      moveIssues(id, payload.moveTo, () => true);
      releases = releases.filter((release) => release.id !== id);
      return tellAboutReleases();
    case "count_unresolved":
      return (lists[`release:${id}`] ?? []).filter(isOpen).length;
    case "choose_project":
      if (payload.isChosen) chosen.add(id);
      else chosen.delete(id);
      return emit("sync", { status, changed: { issues: [], lists: [], projects: true } });
    case "list_fields":
      return listFields;
    case "choose_field":
      listFields = listFields.map((field) =>
        field.id === id ? { ...field, isChosen: payload.isChosen } : field,
      );
      return emit("sync", { status, changed: { issues: [], lists: [], projects: true } });
    case "list_filters":
      return jiraFilters;
    case "find_filters":
      return jiraFilters.filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()));
    case "choose_filter":
      jiraFilters = jiraFilters.map((filter) =>
        filter.id === id ? { ...filter, isChosen: payload.isChosen } : filter,
      );
      return emit("sync", { status, changed: { issues: [], lists: [], projects: true } });
    case "check_query": {
      if (isOffline) throw NEEDS_CONNECTION;
      const { jql } = payload;
      lists[listKey({ kind: "query", id: jql })] = findByQuery(jql).map(({ id }) => id);
      return tellAbout([]);
    }
    case "list_views":
      return [...savedFilters];
    case "save_view": {
      const saved = {
        id: Number(id ?? Math.max(0, ...savedFilters.map(({ id }) => id)) + 1),
        name: payload.name,
        view: payload.view,
      };
      const known = savedFilters.findIndex((filter) => filter.id === saved.id);
      if (known < 0) savedFilters.push(saved);
      else savedFilters[known] = saved;
      return saved.id;
    }
    case "delete_view":
      savedFilters.splice(
        savedFilters.findIndex((filter) => filter.id === Number(id)),
        1,
      );
      return;
    case "read_board":
      return list.kind === "project" ? projectBoard(list.id) : findBoard(list);
    case "read_issue":
      return readIssue(id);
    case "read_issue_row":
      return byId(id) ?? null;
    case "read_issue_rows":
    case "find_issue_rows":
      return rowsOf(payload.ids, payload.fieldId);
    case "forms_of":
      return payload.ids.map((id) => ({
        issueIds: [id],
        fields: byId(id)?.content?.form?.fields ?? [],
      }));
    case "transitions_of":
      return payload.ids.map((id) => ({
        issueId: id,
        transitions: byId(id)?.transitions?.map((way) => ({ ...way, id: way.to.id })) ?? null,
      }));
    case "field_options":
      return optionsOf(payload.fieldId);
    case "find_field_options":
      return optionsOf((payload.field as unknown as Field).id);
    case "search_issues":
      return search(query).slice(0, 50);
    case "find_in_jira":
      if (isOffline) throw NEEDS_CONNECTION;
      return search(query);
    case "open_issue": {
      const key = payload.keyOrLink.match(/[a-z]\w+-\d+/i)?.[0].toUpperCase();
      const found = issues.find((issue) => issue.key === key);
      if (!found) throw `${key ?? "This issue"} does not exist in this demo.`;
      return found.id;
    }
    case "all_comments":
      return byId(id)?.comments ?? [];
    case "issue_history": {
      if (isOffline) throw NEEDS_CONNECTION;
      const issue = ISSUES.find((issue) => issue.id === id);
      return issue ? historyOf(issue) : [];
    }
    case "list_changes":
      return { waiting, rejected };
    case "change_issue":
      return save(id, payload.edit);
    case "change_several_issues":
      for (const { id, edit } of payload.edits) save(id, edit);
      return;
    case "retry_change": {
      const again = rejected.find((change) => change.id === Number(id));
      rejected = rejected.filter((change) => change !== again);
      return again && save(again.issueId, again.edit);
    }
    case "retry_changes": {
      const again = rejected.filter((change) => payload.ids.some((id) => Number(id) === change.id));
      rejected = rejected.filter((change) => !again.includes(change));
      for (const { issueId, edit } of again) save(issueId, edit);
      return;
    }
    case "discard_change":
      rejected = rejected.filter((change) => change.id !== Number(id));
      return;
    case "has_watching":
      return true;
    case "flag_edit": {
      const [added, removed] = payload.isFlagged ? [[IMPEDIMENT], []] : [[], [IMPEDIMENT]];
      return { field: "entries", value: { ...FLAG, added, removed } } satisfies Edit;
    }
    case "assignable_people":
    case "people_in_project":
      return PEOPLE;
    case "find_people":
    case "find_people_in_project":
      return PEOPLE.filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()));
    case "list_priorities":
      return PRIORITIES;
    case "list_labels":
      return LABELS;
    case "possible_parents":
      return search(
        query,
        issues.filter((issue) => issue.id !== id && !issue.kind?.isSubtask),
      );
    case "parents_in_project":
      return search(
        query,
        issues.filter(({ project, kind }) => project?.id === payload.projectId && !kind?.isSubtask),
      );
    case "unfinished_fields":
      return Object.keys(drafts)
        .filter((place) => place.endsWith(` ${id}`))
        .map((place) => place.slice(0, -id.length - 1));
    case "read_draft":
      return drafts[`${field} ${id}`] ?? null;
    case "save_draft":
      if (payload.draft) drafts[`${field} ${id}`] = payload.draft;
      else delete drafts[`${field} ${id}`];
      return;
    case "unfinished_issue":
      return { draft: unfinished, attempt: null };
    case "save_new_issue":
      unfinished = payload.draft;
      return;
    case "create_types":
    case "load_create_types":
      return TYPES;
    case "create_form":
    case "load_create_form":
      return FORM;
    case "create_issue":
      if (isOffline) throw NEEDS_CONNECTION;
      return create(payload.issue);
    case "options_for_new":
    case "find_options_for_new":
      // The form of a new issue asks for no other fields.
      return [];
    case "link_types":
      return LINK_TYPES;
    case "add_link":
      if (isOffline) throw NEEDS_CONNECTION;
      return link(payload.typeId, payload.from, payload.to);
    case "remove_link":
      if (isOffline) throw NEEDS_CONNECTION;
      return unlink(payload.linkId, [payload.issueId, payload.otherId]);
    case "about":
      return {
        version: VERSION,
        // Comes after "Your data is in".
        database: "this browser tab, and gone once you close it or load it again",
        canUpdate: false,
      };
    case "read_diagnostics":
      return `Fettle ${VERSION}, the demo in a browser\n${navigator.userAgent}`;
    case "issue_url":
      return `${SESSION.site}/browse/${byId(id)?.key}`;
    case "project_url":
      return `${SESSION.site}/browse/${PROJECTS.find((project) => project.id === id)?.key}`;
    case "plugin:opener|open_url":
      // The report of a problem. All other addresses are as made up as the data.
      if (payload.url !== "https://github.com/sprotte-dev/fettle/issues/new?template=problem.yml") {
        // A link in a text has no place for an error.
        explain("The demo does not open links. Fettle opens them in your browser.");
        return;
      }
      window.open(payload.url, "_blank", "noopener");
      return;
    case "begin_upload":
    case "open_attachment":
    case "save_attachment":
      throw NO_FILES;
    case "preview_attachment":
      return { kind: "text", text: PAYMENT_LOG };
    case "delete_attachment": {
      if (isOffline) throw NEEDS_CONNECTION;
      const { issueId } = payload;
      const content = byId(issueId)?.content;
      const attachments = content?.attachments.filter((file) => file.id !== id);
      if (content && attachments) change(issueId, { content: { ...content, attachments } });
      void tellAbout([issueId]);
      return true;
    }
    case "add_web_link":
    case "remove_web_link": {
      if (isOffline) throw NEEDS_CONNECTION;
      const { issueId } = payload;
      const link = payload.link as unknown as WebLink;
      const content = byId(issueId)?.content;
      if (!content) return;
      const webLinks = (content.webLinks ?? []).filter(({ id }) => id !== link.id);
      if (command === "add_web_link") {
        const { host } = new URL(link.url);
        if (webLinks.some(({ url }) => url === link.url)) {
          throw "The issue already has a link to this page.";
        }
        webLinks.push({ ...link, id: link.url, host, summary: null, relation: null, app: null });
      }
      change(issueId, { content: { ...content, webLinks } });
      void tellAbout([issueId]);
      return;
    }
    case "keep_issue": {
      const isNew = !lists.recent.includes(id);
      lists.recent = [id, ...lists.recent.filter((other) => other !== id)];
      if (isNew) void tellAbout([]);
      return;
    }
    // The settings then do not offer it.
    case "read_autostart":
    case "set_autostart":
      return null;
    // No page of the demo leads here. Nobody should ever enter a real login.
    case "check_site":
    case "uses_token":
    case "check_login":
    case "log_in":
    case "log_out":
    case "forget_login":
      throw NO_LOGIN;
    // Nothing has to be loaded, kept or updated.
    case "add_to_upload":
    case "cancel_upload":
    case "finish_upload":
    case "find_attached_picture":
    case "show_lists":
    case "take_click":
    case "load_transitions":
    case "load_issue":
    case "load_tabs":
    case "load_web_links":
    case "save_issues_in_tabs":
    case "save_selected_issues":
    case "expect_editable":
    case "find_created_issue":
    case "forget_attempt":
    case "find_update":
    case "download_update":
    case "install_update":
    case "log_window_error":
    case "plugin:window|set_theme":
      return null;
    default:
      throw `The demo cannot do this yet (${command}).`;
  }
}

/** What can happen from outside of the window. */
export const controls = {
  /** From now on, changes wait. */
  goOffline() {
    isOffline = true;
    status = { ...status, error: NEEDS_CONNECTION };
    void tellAbout([]);
  },
  /** Someone else has changed a status at the same time. */
  addConflict(key = "SHOP-142") {
    const issue = issues.find((issue) => issue.key === key)!;
    const before = issue.status;
    change(issue.id, { status: STATUSES.review });
    rejected = [
      {
        id: Date.now(),
        issueId: issue.id,
        issueKey: key,
        edit: { field: "status", value: STATUSES.done },
        before: { field: "status", value: before },
        reason: "Someone else changed the status to In review.",
        isConflict: true,
        isIncomplete: false,
        hasArrived: false,
      },
    ];
    void tellAbout([issue.id]);
  },
  idOf: (key: string) => issues.find((issue) => issue.key === key)?.id,
};

/** The only file that is not an image. */
const PAYMENT_LOG = `09:12:04 Voucher TEA-10 applied, 10.00 EUR
09:12:05 Payment of 24.50 EUR started
09:12:09 Payment confirmed
09:12:09 Gift note is missing on the receipt
`;

/** A gift card with a note, instead of a file from Jira. */
const PICTURE = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#dfe8e6"/><rect x="120" y="70" width="400" height="260" rx="6" fill="#fff"/><path d="M320 70v260M120 200h400" stroke="#62b8ae" stroke-width="18"/><circle cx="320" cy="200" r="34" fill="#23736e"/></svg>`,
)}`;

export function start() {
  mockWindows("main");
  mockIPC((command, payload) => answer(command, (payload ?? {}) as Payload), {
    shouldMockEvents: true,
  });
  Object.assign((window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__, {
    // The query would make a data address invalid without the "#".
    convertFileSrc: () => `${PICTURE}#`,
  });
}
