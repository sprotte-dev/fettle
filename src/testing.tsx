// A made-up backend for the tests of the interface, which run the whole window.
import type { Channel } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockConvertFileSrc, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach } from "vitest";
import type {
  Attachment,
  Board,
  Changes,
  Comment,
  Content,
  CreateForm,
  CreateType,
  Creation,
  Dashboard,
  Draft,
  Edit,
  FilterChoice,
  FilterView,
  Issue,
  InboxItem,
  IssueDetails,
  ListId,
  LinkType,
  ListState,
  LoginProblem,
  Person,
  Priority,
  ProjectChoice,
  SavedFilter,
  Session,
  Status,
  SyncEvent,
  SyncStatus,
  Transition,
} from "./backend";
import type { AdfNode } from "./shared/RichText";
import { loadEditor } from "./editor/Editor";
import { App } from "./shell/App";
import { listKey } from "./shared/saved";

export const STATUSES: Status[] = [
  { id: "1", name: "To Do", category: "toDo" },
  { id: "2", name: "In Progress", category: "inProgress" },
  { id: "3", name: "Done", category: "done" },
];

const PRIORITIES = ["Highest", "High", "Low"].map((name, index) => ({
  id: String(index + 1),
  name,
}));

export const ME = { id: "me", name: "Demo Person" };
export const SAM = { id: "sam", name: "Sam Potter" };

export function issue(id: number, summary: string, category: Status["category"]): Issue {
  return {
    id: String(id),
    key: `DEMO-${id}`,
    summary,
    status: STATUSES.find((status) => status.category === category)!,
    priority: { id: "2", name: "High" },
    assignee: ME,
    updated: "2026-12-01T10:00:00Z",
    isMine: true,
    kind: null,
    labels: [],
    parent: null,
    due: null,
    reporter: null,
    created: null,
    project: null,
    isComplete: true,
    hasCustomers: false,
  };
}

export const ISSUES = [
  issue(1, "Order more tea", "done"),
  issue(2, "Kettle does not whistle", "inProgress"),
  issue(3, "Descale the kettle", "toDo"),
  issue(4, "Label the tea tins", "inProgress"),
];

export const SYNCED: ListState = {
  synced: "2026-12-01T10:00:00Z",
  isLoading: false,
  error: null,
  isShortened: false,
};

/** What the editor makes of a text without formatting. */
export const plain = (text: string): AdfNode => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

export const SESSION: Session = {
  account: "me example.atlassian.net",
  user: ME,
  login: "keychain",
  site: "https://example.atlassian.net",
  email: "demo@example.com",
  isRejected: false,
};

/** What the backend has saved. Every test starts with fresh data and changes what it needs. */
export const backend = {
  /** Every saved issue, or why the database cannot be read. */
  issues: ISSUES as Issue[] | Error,
  /** The issues of every list except "My issues", by `listKey`. */
  lists: {} as Record<string, string[]>,
  states: {} as Record<string, ListState>,
  inbox: [] as InboxItem[],
  /** Runs before the inbox is read, which waits for a promise. */
  onReadInbox: (): unknown => undefined,
  /** The notification that the user has clicked. */
  click: null as { issueId: string | null } | null,
  projects: [] as ProjectChoice[],
  session: SESSION,
  /** What Jira says about a login, which can take a while. */
  onCheckLogin: async (): Promise<LoginProblem | void> => undefined,
  /** Whose login `log_in` switches to. */
  nextSession: SESSION,
  /** Every login that was checked. */
  logins: [] as unknown[],
  jiraFilters: [] as FilterChoice[],
  /** What a search for filters in Jira finds, or why it fails. */
  foundFilters: [] as FilterChoice[] | Error,
  savedFilters: [] as SavedFilter[],
  /** Saved by the account in `SESSION`. */
  dashboards: null as Dashboard[] | null,
  /** Makes `read_dashboards` fail. */
  dashboardsError: undefined as string | undefined,
  boards: [] as Board[],
  /** The projects as boards, by ID. */
  projectBoards: {} as Record<string, Board>,
  /** From the highest to the lowest. */
  priorities: [] as Priority[],
  /** What only Jira has, or why it cannot be reached. */
  jira: [] as Issue[] | Promise<Issue[]> | Error,
  status: {} as SyncStatus,
  changes: {} as Changes,
  comments: [] as Comment[],
  /** Those that only `all_comments` returns, or why it fails. */
  olderComments: [] as Comment[] | Promise<Comment[]> | Error,
  /** By issue ID. All others have nothing. */
  contents: {} as Record<string, Content>,
  linkTypes: [] as LinkType[],
  /** Runs before a file or a link is changed, which waits for a promise. */
  onSend: (): unknown => undefined,
  /** What was attached: the issue, the name and the content. */
  attached: [] as [issueId: string, name: string, content: string][],
  /** What an issue has instead of "Description 1". */
  descriptions: {} as Record<string, AdfNode | null>,
  /** By field and issue ID. Those of another account start with its name. */
  drafts: {} as Record<string, Draft>,
  /** The unfinished new issue, and whether one was sent without an answer. */
  unfinished: { draft: null, attempt: null } as { draft: unknown; attempt: unknown },
  /** What Fettle remembers from Jira for new issues. */
  remembered: { types: null, forms: {} } as {
    types: CreateType[] | null;
    forms: Record<string, CreateForm>;
  },
  /** What Jira offers for new issues, or why it cannot be reached. Forms are by type ID. */
  offered: { types: [], forms: {} } as
    | { types: CreateType[]; forms: Record<string, CreateForm> }
    | Error,
  /** What happens to a new issue, which waits for a promise. */
  onCreate: (): Creation | Promise<Creation> => ({ result: "created", key: "DEMO-9", id: "9" }),
  /** What looking for a lost issue finds. */
  onFindCreated: (): Creation | null | Promise<Creation | null> => null,
  /** What every edit was based on, in the order of the edits. */
  before: [] as (Edit | undefined)[],
  transitions: [] as Transition[],
  /** Issues without details until `load_issue` has loaded them. */
  notLoaded: new Set<string>(),
  /** Makes `load_issue` fail. */
  loadError: undefined as string | undefined,
  /** Makes `save_draft` fail. */
  draftError: undefined as string | undefined,
  /** Runs when `load_issue` succeeds, which waits for a promise. */
  onLoad: (): unknown => undefined,
  /** Run before an edit or a draft is saved, which waits for a promise. */
  onSave: (): unknown => undefined,
  onSaveDraft: (): unknown => undefined,
  /** Answers instead of Jira's search for people. */
  onFindPeople: (_query: string): Person[] | Promise<Person[]> => [],
  /** Every edit, retry and discard the app has asked for. */
  requests: [] as unknown[],
  /** The lists on the screen, as the sync knows them. */
  visible: [] as string[],
  /** The lists the app has read. */
  read: [] as string[],
  loaded: [] as string[],
  kept: [] as string[],
  /** Pages opened in the browser. */
  opened: [] as string[],
  /** Whether the window is gone. */
  isClosed: false,
};

function readList(list: ListId, issues: Issue[]) {
  const key = listKey(list);
  backend.read.push(key);
  const state = backend.states[key] ?? { ...SYNCED, synced: backend.status.lastSync };
  if (list.kind === "mine") return { issues: issues.filter(({ isMine }) => isMine), state };
  const ids = backend.lists[key] ?? [];
  return { issues: issues.filter(({ id }) => ids.includes(id)), state };
}

function readIssue(id: string, issues: Issue[]): IssueDetails | null {
  const issue = issues.find((issue) => issue.id === id);
  if (!issue) return null;
  const isLoaded = !backend.notLoaded.has(id);
  return {
    ...issue,
    detailsFrom: isLoaded ? issue.updated : null,
    description: !isLoaded
      ? null
      : id in backend.descriptions
        ? backend.descriptions[id]
        : plain(`Description ${id}`),
    transitions: isLoaded ? backend.transitions : null,
    comments: [...backend.comments],
    commentCount:
      backend.comments.length +
      (Array.isArray(backend.olderComments) ? backend.olderComments.length : 1),
    content: isLoaded ? contentOf(id) : null,
  };
}

const contentOf = (id: string): Content =>
  backend.contents[id] ?? { attachments: [], links: [], subtasks: [] };

/** The file that the window is handing over. There is never more than one. */
let upload = { issueId: "", name: "", content: "" };

/** Everything about files and links. */
async function answerContent(command: string, payload: Payload) {
  const { id, issueId, from, to, linkId } = payload;
  switch (command) {
    case "all_comments":
      if (backend.olderComments instanceof Error) throw backend.olderComments.message;
      return [...(await backend.olderComments), ...backend.comments];
    case "open_attachment":
    case "save_attachment": {
      backend.requests.push([command, id]);
      await backend.onSend();
      const { name } = contentOf(issueId).attachments.find((attachment) => attachment.id === id)!;
      return command === "save_attachment" ? name : !name.endsWith(".command");
    }
    case "begin_upload":
      if (payload.account !== backend.session.account) throw "Another Jira account.";
      upload = { issueId, name: payload.name, content: "" };
      return 1;
    case "cancel_upload":
      backend.requests.push([command, id]);
      return;
    case "add_to_upload":
      upload.content += new TextDecoder().decode(payload as unknown as ArrayBuffer);
      return;
    case "finish_upload": {
      const { issueId, name, content } = upload;
      backend.attached.push([issueId, name, content]);
      payload.onProgress.onmessage(content.length / 2);
      await backend.onSend();
      const { attachments, ...others } = contentOf(issueId);
      const added = attachment(`new ${attachments.length}`, name);
      backend.contents[issueId] = { ...others, attachments: [...attachments, added] };
      return;
    }
    case "link_types":
      return backend.linkTypes;
    case "add_link":
      backend.requests.push([command, payload.typeId, from, to]);
      return backend.onSend();
    case "remove_link": {
      backend.requests.push([command, issueId, linkId]);
      await backend.onSend();
      const { links, ...others } = contentOf(issueId);
      backend.contents[issueId] = { ...others, links: links.filter(({ id }) => id !== linkId) };
      return;
    }
  }
}

export const attachment = (id: string, name: string): Attachment => ({
  id,
  name,
  size: 240_000,
  author: SAM.name,
  created: "2026-11-30T10:00:00Z",
  isImage: name.endsWith(".png"),
  mediaId: null,
});

/** Saves an edit like the real backend does. */
async function save(id: string, edit: Edit) {
  backend.requests.push([id, edit]);
  await backend.onSave();
  backend.issues = (backend.issues as Issue[]).map((issue) => {
    if (issue.id !== id || edit.field === "comment" || edit.field === "description") {
      return { ...issue };
    }
    if (edit.field === "labels") {
      const { added, removed } = edit.value;
      const labels = issue.labels.filter((label) => !removed.includes(label));
      return { ...issue, labels: [...labels, ...added] };
    }
    const changed = { ...issue, [edit.field]: edit.value };
    return { ...changed, isMine: changed.assignee?.id === ME.id };
  });
  if (edit.field === "description") backend.descriptions[id] = edit.value;
  if (edit.field === "comment") {
    const created = "2026-12-01T10:00:00Z";
    backend.comments.push({
      id: "new",
      author: ME,
      created,
      body: edit.value.body,
      isWaiting: true,
      isInternal: edit.value.audience === "team",
    });
  }
}

/** A text can arrive after the user has switched the account. */
function saveDraft({ account, field, id, draft }: Payload) {
  const isCurrent = account === backend.session.account;
  const key = isCurrent ? `${field} ${id}` : `${account} ${field} ${id}`;
  if (draft) backend.drafts[key] = draft;
  else delete backend.drafts[key];
}

type Payload = Record<string, string> & {
  edit: Edit;
  before?: Edit;
  list: ListId;
  lists: ListId[];
  dashboards: Dashboard[];
  draft: Draft | null;
  isChosen: boolean;
  ids: string[];
  isRead: boolean;
  onProgress: Channel<number>;
  view: FilterView;
};

async function create(find: () => Creation | null | Promise<Creation | null>) {
  backend.unfinished.attempt ??= {};
  const creation = await find();
  if (creation && creation.result !== "unknown") backend.unfinished.attempt = null;
  if (creation?.result === "created") {
    backend.unfinished.draft = null;
    const created = issue(9, "Kettle leaks", "toDo");
    if (creation.id) backend.issues = [created, ...(backend.issues as Issue[])];
    await emit("sync", {
      status: backend.status,
      changed: { issues: ["9"], lists: [{ kind: "mine" }], projects: false },
    });
  }
  return creation;
}

async function answer(command: string, payload: Payload) {
  if (command === "sync_status") return backend.status;
  if (command === "show_lists") {
    backend.visible = payload.lists.map(listKey);
    return;
  }
  if (command === "read_session") return backend.session;
  if (command === "take_click") {
    const { click } = backend;
    backend.click = null;
    return click;
  }
  const { issues } = backend;
  if (issues instanceof Error) throw issues.message;
  const { id, query, edit, list, url, field } = payload;
  switch (command) {
    case "read_list":
      return readList(list, issues);
    case "list_states": {
      const chosen = backend.projects.filter(({ isChosen }) => isChosen);
      const filters = backend.jiraFilters.filter(({ isChosen }) => isChosen);
      const keys = [...chosen.map(({ id }) => `project:${id}`), ...filters.map(({ id }) => `filter:${id}`)];
      const synced = Object.fromEntries(keys.map((key) => [key, SYNCED]));
      return Object.entries({ ...synced, ...backend.states }).map(([key, state]) => {
        const [kind, id] = key.split(":");
        return [id === undefined ? { kind } : { kind, id }, state];
      });
    }
    case "read_inbox":
      await backend.onReadInbox();
      return backend.inbox;
    case "mark_events": {
      const { ids, isRead } = payload;
      backend.requests.push([command, ids, isRead]);
      backend.inbox = backend.inbox.map(({ issue, events }) => ({
        issue,
        events: events.map((event) => (ids.includes(event.id) ? { ...event, isRead } : event)),
      }));
      return emit("sync", {
        status: backend.status,
        changed: { issues: [], lists: [{ kind: "inbox" }], projects: false },
      });
    }
    case "list_projects":
      return backend.projects;
    case "list_filters":
      return backend.jiraFilters;
    case "find_filters":
      if (backend.foundFilters instanceof Error) throw backend.foundFilters.message;
      return backend.foundFilters;
    case "choose_filter": {
      const others = backend.jiraFilters.filter((filter) => filter.id !== id);
      const filter = { id, name: payload.name, isChosen: payload.isChosen };
      backend.jiraFilters = [...others, filter];
      return emit("sync", {
        status: backend.status,
        changed: { issues: [], lists: [{ kind: "filter", id }], projects: true },
      });
    }
    case "list_views":
      return backend.savedFilters;
    case "save_view": {
      const saved = { id: Number(id ?? backend.savedFilters.length + 1), name: payload.name };
      const others = backend.savedFilters.filter((filter) => filter.id !== saved.id);
      // The database only keeps text.
      const view = JSON.parse(JSON.stringify(payload.view));
      backend.savedFilters = [...others, { ...saved, view }];
      return saved.id;
    }
    case "delete_view":
      backend.savedFilters = backend.savedFilters.filter((filter) => filter.id !== Number(id));
      return;
    case "read_dashboards":
      if (backend.dashboardsError) throw backend.dashboardsError;
      return backend.dashboards;
    case "save_dashboards":
      await backend.onSave();
      // The database only keeps text.
      backend.dashboards = JSON.parse(JSON.stringify(payload.dashboards));
      return;
    case "check_login": {
      const { site, email, token } = payload;
      backend.logins.push({ site, email, token });
      const problem = await backend.onCheckLogin();
      if (problem) throw problem;
      const isOther = backend.session.account !== backend.nextSession.account;
      const { waiting, rejected } = backend.changes;
      return isOther && backend.session.account ? waiting + rejected.length : 0;
    }
    case "log_in":
      backend.session = backend.nextSession;
      return emit("session");
    case "log_out":
      backend.session = { ...SESSION, account: null, user: null, login: "missing", site: null, email: null };
      return emit("session");
    case "about":
      return { version: "0.1.0", database: "/Users/demo/fettle.db" };
    case "read_board": {
      const { list } = payload;
      if (list.kind === "project") return backend.projectBoards[list.id] ?? null;
      return backend.boards.find((board) => list.kind === "board" && board.id === list.id) ?? null;
    }
    case "choose_project":
      backend.projects = backend.projects.map((project) =>
        project.id === id ? { ...project, isChosen: payload.isChosen } : project,
      );
      return emit("sync", {
        status: backend.status,
        changed: { issues: [], lists: [{ kind: "project", id }], projects: true },
      });
    case "find_in_jira":
      if (backend.jira instanceof Error) throw backend.jira.message;
      return backend.jira;
    case "open_issue": {
      const known = issues.find(({ key }) => key === payload.keyOrLink);
      if (known) return known.id;
      if (backend.jira instanceof Error) throw backend.jira.message;
      const loaded = (await backend.jira).find(({ key }) => key === payload.keyOrLink);
      if (!loaded) throw `${payload.keyOrLink} does not exist, or you are not allowed to see it.`;
      backend.issues = [...issues, loaded];
      return loaded.id;
    }
    case "read_issue":
      return readIssue(id, issues);
    case "load_issue":
      if (backend.loadError) throw backend.loadError;
      backend.loaded.push(id);
      backend.notLoaded.delete(id);
      return backend.onLoad();
    case "keep_issue":
      backend.kept.push(id);
      return;
    case "list_changes":
      return backend.changes;
    case "change_issue":
      if (JSON.stringify(edit.value).includes("Too much")) throw "The disk is full";
      backend.before.push(payload.before);
      return save(id, edit);
    case "retry_change":
    case "discard_change":
      backend.requests.push([command, id]);
      backend.changes = { waiting: 0, rejected: backend.changes.rejected.slice(1) };
      return;
    case "assignable_people":
      return [ME, SAM];
    case "find_people":
      return backend.onFindPeople(query);
    case "list_priorities":
      return backend.priorities;
    case "list_labels":
      return ["kitchen", "urgent"];
    case "possible_parents":
      return issues.filter(
        (issue) => issue.id !== id && issue.summary.toLowerCase().includes(query.toLowerCase()),
      );
    case "read_draft":
      if (backend.draftError) throw backend.draftError;
      return backend.drafts[`${field} ${id}`] ?? null;
    case "save_draft":
      await backend.onSaveDraft();
      if (backend.draftError) throw backend.draftError;
      saveDraft(payload);
      return;
    case "unfinished_issue":
      if (backend.draftError) throw backend.draftError;
      return { account: backend.session.account, ...backend.unfinished };
    case "save_new_issue":
      if (backend.draftError) throw backend.draftError;
      if (payload.account === backend.session.account) {
        backend.unfinished.draft = payload.draft;
      }
      return;
    case "create_types":
      return backend.remembered.types;
    case "create_form":
      return backend.remembered.forms[payload.typeId] ?? null;
    case "load_create_types":
      if (backend.offered instanceof Error) throw backend.offered.message;
      return backend.offered.types;
    case "load_create_form":
      if (backend.offered instanceof Error) throw backend.offered.message;
      return backend.offered.forms[payload.typeId];
    case "people_in_project":
      return [ME, SAM];
    case "parents_in_project":
      return issues.filter(({ summary }) => summary.toLowerCase().includes(query.toLowerCase()));
    case "create_issue":
      if (backend.unfinished.attempt && !payload.isAgain) {
        throw "Fettle has already sent a new issue.";
      }
      return create(async () => {
        const found = payload.isAgain ? await backend.onFindCreated() : null;
        if (found) return found;
        backend.requests.push(payload.issue);
        return backend.onCreate();
      });
    case "find_created_issue":
      return create(backend.onFindCreated);
    case "forget_attempt":
      if (backend.draftError) throw backend.draftError;
      backend.unfinished.attempt = null;
      return;
    case "project_url":
      return `https://example.atlassian.net/browse/${id}`;
    case "plugin:window|destroy":
      backend.isClosed = true;
      return;
    case "issue_url":
      return `https://example.atlassian.net/browse/DEMO-${id}`;
    case "plugin:opener|open_url":
      backend.opened.push(url);
      return;
    case "search_issues":
      if (query === "broken") throw "The disk is full";
      if (query === "tea tins") return new Promise(() => {});
      return issues.filter((issue) => issue.summary.toLowerCase().includes(query));
    default:
      return answerContent(command, payload);
  }
}

/** Whether the window is too small for a list and an issue next to each other. */
let isNarrow = false;

export function makeNarrow() {
  isNarrow = true;
}

/** Call this once in every file that renders the window. */
export function useBackend() {
  beforeAll(async () => {
    // The editor asks for it to find out what Cmd is.
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    await loadEditor();
    // jsdom has no layout, no dialogs and no media queries.
    Object.defineProperty(Element.prototype, "clientHeight", { value: 600 });
    Object.defineProperty(Element.prototype, "clientWidth", { value: 800 });
    Element.prototype.scrollIntoView = () => {};
    Object.defineProperty(Element.prototype, "scrollHeight", { value: 1_000_000 });
    Element.prototype.scrollTo = function (this: Element, options) {
      this.scrollTop = (options as unknown as ScrollToOptions).top ?? 0;
      this.dispatchEvent(new Event("scroll"));
    } as Element["scrollTo"];
    HTMLElement.prototype.showPopover = function () {
      this.style.display = "block";
    };
    const focusedBefore = new WeakMap<HTMLDialogElement, Element | null>();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
      focusedBefore.set(this, document.activeElement);
      this.querySelector<HTMLElement>("input, button")?.focus();
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      (focusedBefore.get(this) as HTMLElement | undefined)?.focus();
    };
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    document.elementFromPoint = () => null;
    window.matchMedia = () =>
      Object.assign(new EventTarget(), { matches: isNarrow }) as MediaQueryList;
  });

  beforeEach(() => {
    isNarrow = false;
    localStorage.clear();
    document.documentElement.style.colorScheme = "";
    Object.assign(backend, {
      issues: ISSUES,
      lists: {},
      states: {},
      inbox: [],
      onReadInbox: (): unknown => undefined,
      click: null,
      projects: [],
      session: SESSION,
      onCheckLogin: async () => undefined,
      nextSession: SESSION,
      logins: [],
      jiraFilters: [],
      foundFilters: [],
      savedFilters: [],
      dashboards: null,
      dashboardsError: undefined,
      visible: [],
      boards: [],
      projectBoards: {},
      priorities: PRIORITIES,
      jira: [],
      status: { lastSync: "2026-12-01T10:00:00Z", error: null },
      changes: { waiting: 0, rejected: [] },
      comments: [],
      olderComments: [],
      contents: {},
      linkTypes: [
        { id: "1", outward: "blocks", inward: "is blocked by" },
        { id: "2", outward: "relates to", inward: "relates to" },
      ],
      onSend: (): unknown => undefined,
      attached: [],
      descriptions: {},
      drafts: {},
      unfinished: { draft: null, attempt: null },
      remembered: { types: null, forms: {} },
      offered: { types: [], forms: {} },
      onCreate: () => ({ result: "created", key: "DEMO-9", id: "9" }),
      onFindCreated: () => null,
      before: [],
      transitions: STATUSES.map((to) => ({ to, needsInput: false, resolutions: [], hasUnknownForm: false })),
      notLoaded: new Set(),
      loadError: undefined,
      draftError: undefined,
      onLoad: (): unknown => undefined,
      onSave: (): unknown => undefined,
      onSaveDraft: (): unknown => undefined,
      onFindPeople: () => [],
      requests: [],
      read: [],
      loaded: [],
      kept: [],
      opened: [],
      isClosed: false,
    });
    mockWindows("main");
    mockConvertFileSrc("macos");
    mockIPC((command, payload) => answer(command, (payload ?? {}) as Payload), {
      shouldMockEvents: true,
    });
  });

  afterEach(async () => {
    cleanup();
    // Lets the app stop listening for events before the backend is gone.
    await new Promise((resolve) => setTimeout(resolve));
    clearMocks();
  });
}

interface Finished {
  status?: SyncStatus;
  changed?: Partial<SyncEvent["changed"]>;
}

export const finishSync = ({ status = backend.status, changed }: Finished) =>
  act(() =>
    emit("sync", { status, changed: { issues: [], lists: [], projects: false, ...changed } }),
  );

/** Tells the window that the login is different now. */
export function changeSession(change: Partial<Session>) {
  backend.session = { ...backend.session, ...change };
  return act(() => emit("session"));
}

/** Renders the window and waits for the first list. */
export async function renderApp() {
  const user = userEvent.setup();
  render(<App />);
  await screen.findAllByRole("option");
  return user;
}

export const selected = () => screen.getByRole("option", { selected: true }).textContent;
