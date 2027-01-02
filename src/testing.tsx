// A made-up backend for the tests of the interface, which run the whole window.
import type { Channel } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockConvertFileSrc, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach } from "vitest";
import type {
  Attachment,
  Autostart,
  Board,
  Changes,
  Click,
  Comment,
  CommentText,
  Content,
  CreateForm,
  CreateType,
  Creation,
  Dashboard,
  Draft,
  Edit,
  Field,
  FieldOption,
  FieldTab,
  FieldValue,
  FilterChoice,
  FilterView,
  HistoryEntry,
  Issue,
  InboxItem,
  IssueDetails,
  IssueEdit,
  KnownStatus,
  ListField,
  ListId,
  LinkType,
  ListState,
  LoginProblem,
  NewIssue,
  NewRelease,
  NewVersion,
  Person,
  Preview,
  Priority,
  ProjectChoice,
  Release,
  ReleaseChange,
  SavedFilter,
  Session,
  SessionEvent,
  Status,
  SyncEvent,
  SyncStatus,
  Transition,
  WebLink,
  UploadOutcome,
  WindowError,
} from "./backend";
import type { Draft as NewDraft } from "./create/newIssue";
import type { AdfNode } from "./shared/RichText";
import { loadEditor } from "./editor/Editor";
import { App } from "./shell/App";
import { listKey } from "./shared/saved";
import { finder } from "./shared/text";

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

export function issue(id: number | string, summary: string, category: Status["category"]): Issue {
  return {
    id: String(id),
    key: `DEMO-${id}`,
    summary,
    status: STATUSES.find((status) => status.category === category)!,
    priority: { id: "2", name: "High" },
    assignee: ME,
    updated: "2026-12-01T10:00:00Z",
    isMine: true,
    isFlagged: false,
    impediment: null,
    kind: null,
    labels: [],
    parent: null,
    due: null,
    reporter: null,
    creator: null,
    created: null,
    project: null,
    isComplete: true,
    hasCustomers: false,
    watching: { isWatching: false, count: 2 },
    others: {},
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
  tokenExpires: null,
  isRejected: false,
};

export const known = ({ id, name, category }: Status): KnownStatus => ({
  name,
  category,
  stage: category,
  ids: [id],
});

/** What the backend has saved. Every test starts with fresh data and changes what it needs. */
const freshBackend = () => ({
  /** Every saved issue, or why the database cannot be read. */
  issues: [...ISSUES] as Issue[] | Error,
  /** The issues of every list except "My issues", by `listKey`. */
  lists: {} as Record<string, string[]>,
  states: {} as Record<string, ListState>,
  /** Runs before a list is read, which waits for a promise. */
  onReadList: (): unknown => undefined,
  inbox: [] as InboxItem[],
  /** Runs before the inbox is read, which waits for a promise. */
  onReadInbox: (): unknown => undefined,
  /** The notification that the user has clicked. */
  click: null as Click | null,
  projects: [] as ProjectChoice[],
  /** All fields that lists can show. */
  listFields: [] as ListField[],
  hasWatching: true,
  session: SESSION,
  /** The one that is in use. */
  token: "",
  /** Why there is no such site, if so. */
  onCheckSite: async (): Promise<LoginProblem | void> => undefined,
  /** What Jira says about a login, which can take a while. */
  onCheckLogin: async (): Promise<LoginProblem | void> => undefined,
  /** Whose login `log_in` switches to. */
  nextSession: SESSION,
  /** Every login that was checked. */
  logins: [] as unknown[],
  /** What Jira says about a changed release, which can take a while. */
  onChangeRelease: (): unknown => undefined,
  jiraFilters: [] as FilterChoice[],
  /** What a search for filters in Jira finds, or why it fails. */
  foundFilters: [] as FilterChoice[] | Error,
  savedFilters: [] as SavedFilter[],
  /** What Jira says about a query, which waits for a promise. */
  onCheckQuery: (_jql: string): unknown => undefined,
  lastFilterId: 0,
  /** Saved by the account in `SESSION`. */
  dashboards: null as Dashboard[] | null,
  /** Makes `read_dashboards` fail. */
  dashboardsError: undefined as string | undefined,
  /** From open to done. */
  statuses: STATUSES.map(known),
  /** Makes `list_statuses` fail. */
  statusesError: undefined as string | undefined,
  statusOrder: null as KnownStatus[] | null,
  boards: [] as Board[],
  /** The projects as boards, by ID. */
  projectBoards: {} as Record<string, Board>,
  /** From the highest to the lowest. */
  priorities: [...PRIORITIES] as Priority[],
  /** What only Jira has, or why it cannot be reached. */
  jira: [] as Issue[] | Promise<Issue[]> | Error,
  /** Of the account in `session`. */
  status: { lastSync: SYNCED.synced, error: null } as Omit<SyncStatus, "account">,
  changes: { waiting: 0, rejected: [] } as Changes,
  retriedFields: new Set<string>(),
  /** The latest comments by issue ID. */
  comments: {} as Record<string, Comment[]>,
  nextComment: 1,
  /** Those that only `all_comments` returns, or why it fails, by issue ID. */
  olderComments: {} as Record<string, Comment[] | Promise<Comment[]> | Error>,
  commentRights: { canEdit: true, canDelete: true },
  /** The changes to `olderComments` that Jira does not have yet, by issue ID. */
  waitingEdits: {} as Record<string, CommentText[]>,
  /** What `issue_history` returns, or why it fails, by issue ID. */
  history: {} as Record<string, HistoryEntry[] | Promise<HistoryEntry[]> | Error>,
  /** By issue ID. All others have nothing. */
  contents: {} as Record<string, Content>,
  /** Of every issue that is loaded. */
  tabs: null as FieldTab[] | null,
  linkTypes: [
    { id: "1", outward: "blocks", inward: "is blocked by" },
    { id: "2", outward: "relates to", inward: "relates to" },
  ] as LinkType[],
  /** What `load_web_links` finds, or why it fails, by issue ID. All others stay as they are. */
  webLinks: {} as Record<string, WebLink[] | Error>,
  /** What `preview_attachment` returns, or why it fails, by the ID of the attachment. */
  previews: {} as Record<string, Preview | Error>,
  /** Runs before a file or a link is changed, which waits for a promise. */
  onSend: (): unknown => undefined,
  uploadOutcome: { result: "attached" } as UploadOutcome,
  /** Whether Jira tells how texts refer to attachments. */
  hasMediaIds: true,
  /** Whether no other app has a deleted file open. */
  isCopyGone: true,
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
    | { types: CreateType[] | Promise<CreateType[]>; forms: Record<string, CreateForm> }
    | Error,
  /** What happens to a new issue, which waits for a promise. */
  onCreate: (): Creation | Promise<Creation> => ({ result: "created", key: "DEMO-9", id: "9" }),
  /** Whether customers can see a new issue. */
  isCreatedPublic: false,
  /** What looking for a lost issue finds. */
  onFindCreated: (): Creation | null | Promise<Creation | null> => null,
  /** What every edit was based on, in the order of the edits. */
  before: [] as (Edit | undefined)[],
  transitions: STATUSES.map<Transition>((to) => ({
    to,
    needsInput: false,
    resolutions: [],
    fields: [],
    optional: [],
    hasUnknownForm: false,
  })),
  /** Instead of `transitions`, by issue. */
  transitionsOf: {} as Record<string, Transition[]>,
  /** Issues without details until `load_issue` has loaded them. */
  notLoaded: new Set<string>(),
  /** Issues whose fields only Jira has, except for those of the lists. */
  unknownValues: new Set<string>(),
  /** Makes `load_issue` fail. */
  loadError: undefined as string | undefined,
  /** Makes `save_draft` fail. */
  draftError: undefined as string | undefined,
  /** Makes `expect_editable` fail. */
  textWaiting: undefined as string | undefined,
  /** Runs when `load_issue` succeeds, which waits for a promise. */
  onLoad: (): unknown => undefined,
  /** Run before an edit or a draft is saved, which waits for a promise. */
  onSave: (): unknown => undefined,
  onSaveDraft: (): unknown => undefined,
  /** Answers instead of Jira's search for people. */
  onFindPeople: (_query: string): Person[] | Promise<Person[]> => [],
  /** What Fettle remembers for a field, by its ID. */
  options: {} as Record<string, FieldOption[]>,
  /** What Jira finds for a field, which waits for a promise. */
  onFindOptions: (_query: string): FieldOption[] | Promise<FieldOption[]> => [],
  /** Every edit, retry and discard the app has asked for. */
  requests: [] as unknown[],
  /** The lists on the screen, as the sync knows them. */
  visible: [] as string[],
  /** The lists the app has read. */
  read: [] as string[],
  loaded: [] as string[],
  /** Issues that `load_tabs` was called for. */
  askedForTabs: [] as string[],
  kept: [] as string[],
  inTabs: [] as string[],
  /** Selected issues that stay saved. */
  selected: [] as string[],
  /** Pages opened in the browser. */
  opened: [] as string[],
  canUpdate: false,
  /** What `read_diagnostics` returns, or why it fails. */
  diagnostics: "Fettle 0.1.0 (development)" as string | Error,
  /** The errors that the window has sent to the log. */
  windowErrors: [] as WindowError[],
  autostart: null as Autostart,
  /** Runs after `read_autostart` has read it, which waits for a promise. */
  onReadAutostart: (): unknown => undefined,
  /** What `set_autostart` leads to, or why it fails. */
  onSetAutostart: (isOn: boolean): Autostart => (isOn ? "on" : "off"),
  /** What GitHub has, or why it cannot be reached. */
  newVersion: null as NewVersion | null | Error,
  updateChecks: 0,
  onDownload: (_onProgress: (percentage: number) => void): unknown => undefined,
  /** The real one restarts Fettle, so it never comes back. */
  onInstall: (): unknown => new Promise(() => {}),
});

export const backend = freshBackend();

function readList(list: ListId, issues: Issue[]) {
  const key = listKey(list);
  backend.read.push(key);
  const state = backend.states[key] ?? { ...SYNCED, synced: backend.status.lastSync };
  if (list.kind === "mine") return { issues: issues.filter(({ isMine }) => isMine), state };
  const ids = backend.lists[key] ?? [];
  if (["board", "filter", "query", "recent"].includes(list.kind)) {
    const byId = new Map(issues.map((issue) => [issue.id, issue]));
    return { issues: ids.flatMap((id) => byId.get(id) ?? []), state };
  }
  return { issues: issues.filter(({ id }) => ids.includes(id)), state };
}

function readIssue(id: string, issues: Issue[]): IssueDetails | null {
  const issue = issues.find((issue) => issue.id === id);
  if (!issue) return null;
  const isLoaded = !backend.notLoaded.has(id);
  const comments = backend.comments[id] ?? [];
  const older = backend.olderComments[id] ?? [];
  return {
    ...issue,
    detailsFrom: isLoaded ? issue.updated : null,
    description: !isLoaded
      ? null
      : id in backend.descriptions
        ? backend.descriptions[id]
        : plain(`Description ${id}`),
    transitions: isLoaded ? (backend.transitionsOf[id] ?? backend.transitions) : null,
    comments: [...comments],
    commentCount: comments.length + (Array.isArray(older) ? older.length : 1),
    ownComments: {
      userId: ME.id,
      ...backend.commentRights,
      edits: backend.waitingEdits[id] ?? NO_EDITS,
    },
    content: isLoaded ? contentOf(id) : null,
    tabs: isLoaded ? backend.tabs : null,
  };
}

/** The value of a field that no list shows comes from the details. */
const rowsWith = (
  fieldId: string | undefined,
  issues: Issue[],
  ids: string[],
  isKnown: (issue: Issue) => boolean,
) =>
  issues
    .filter(({ id }) => ids.includes(id))
    .map((issue) => {
      if (!fieldId || fieldId in issue.others || !isKnown(issue)) return issue;
      const field = contentOf(issue.id).fields?.find(({ id }) => id === fieldId);
      return { ...issue, others: { ...issue.others, [fieldId]: field?.value ?? null } };
    });

export const EMPTY_CONTENT: Content = {
  attachments: [],
  links: [],
  webLinks: [],
  subtasks: [],
  fields: [],
  form: { fields: [], canEdit: true, isGeneral: false },
  rights: { canEdit: true, canDelete: true },
  deletable: "all",
};

const NO_EDITS: CommentText[] = [];

const contentOf = (id: string): Content => backend.contents[id] ?? EMPTY_CONTENT;

/** The file that the window is handing over. There is never more than one. */
let upload: { issueId: string; name: string; parts: ArrayBuffer[] };

/** Those of a project are in `backend.projects`, their issues in `backend.lists`. */
async function answerReleases(command: string, payload: Payload) {
  const { id, projectId, moveTo } = payload;
  const issuesIn = (id: string) => (backend.lists[`release:${id}`] ??= []);
  const isOpen = (id: string) =>
    (backend.issues as Issue[]).some(
      (issue) => issue.id === id && issue.status.category !== "done",
    );
  const update = (change: (releases: Release[], projectId: string) => Release[]) => {
    backend.projects = backend.projects.map((project) => ({
      ...project,
      releases: change(project.releases, project.id),
    }));
  };
  const move = (from: string, to: string | undefined, isMoved: (id: string) => boolean) => {
    const moved = issuesIn(from).filter(isMoved);
    backend.lists[`release:${from}`] = issuesIn(from).filter((id) => !moved.includes(id));
    if (to) issuesIn(to).push(...moved);
  };
  if (command === "count_unresolved") return issuesIn(id).filter(isOpen).length;
  const { release, change } = payload;
  backend.requests.push([command, id ?? projectId, release ?? change ?? moveTo]);
  await backend.onChangeRelease();
  if (command === "create_release") {
    const added = { ...makeRelease(release.name, projectId), ...release };
    update((all, id) => (id === projectId ? [...all, added] : all));
  } else if (command === "change_release") {
    const { moveOpenTo, ...changed } = change;
    if (moveOpenTo) move(id, moveOpenTo, isOpen);
    update((all) =>
      all.map((release) => (release.id === id ? { ...release, ...changed } : release)),
    );
  } else {
    move(id, moveTo, () => true);
    update((all) => all.filter((release) => release.id !== id));
  }
  const lists = [id, moveTo, change?.moveOpenTo].flatMap((id) =>
    id ? [{ kind: "release" as const, id }] : [],
  );
  return tellAbout({ issues: [], lists, projects: true });
}

/** The data of this account is different. */
function tellAbout(
  changed: SyncEvent["changed"],
  status = backend.status,
  { account } = backend.session,
) {
  return emit("sync", { account, status: { account, ...status }, changed } satisfies SyncEvent);
}

const tellSession = () =>
  emit("session", { account: backend.session.account } satisfies SessionEvent);

export const makeRelease = (name: string, projectId = "1"): Release => ({
  id: name,
  projectId,
  name,
  description: "",
  start: null,
  date: null,
  isReleased: false,
  isArchived: false,
  issues: { toDo: 0, inProgress: 0, done: 0 },
});

async function answerContent(command: string, payload: Payload) {
  const { id, issueId, from, to, linkId } = payload;
  switch (command) {
    case "all_comments": {
      const older = backend.olderComments[id] ?? [];
      if (older instanceof Error) throw older.message;
      return [...(await older), ...(backend.comments[id] ?? [])];
    }
    case "issue_history": {
      backend.requests.push([command, id]);
      const history = backend.history[id] ?? [];
      if (history instanceof Error) throw history.message;
      return history;
    }
    case "preview_attachment": {
      const preview = backend.previews[id] ?? { kind: "unknown" };
      if (preview instanceof Error) throw preview.message;
      return preview;
    }
    case "open_attachment":
    case "save_attachment": {
      backend.requests.push([command, id]);
      await backend.onSend();
      const { name } = contentOf(issueId).attachments.find((attachment) => attachment.id === id)!;
      return command === "save_attachment" ? name : !name.endsWith(".command");
    }
    case "delete_attachment": {
      backend.requests.push([command, issueId, id]);
      await backend.onSend();
      const { attachments, ...others } = contentOf(issueId);
      const left = attachments.filter((attachment) => attachment.id !== id);
      backend.contents[issueId] = { ...others, attachments: left };
      return backend.isCopyGone;
    }
    case "begin_upload":
      upload = { issueId, name: payload.name, parts: [] };
      return 1;
    case "cancel_upload":
      backend.requests.push([command, id]);
      return;
    case "add_to_upload":
      upload.parts.push(payload as unknown as ArrayBuffer);
      return;
    case "finish_upload": {
      const { issueId, name, parts } = upload;
      const file = new Blob(parts);
      backend.attached.push([issueId, name, await file.text()]);
      payload.onProgress.onmessage(file.size / 2);
      await backend.onSend();
      if (backend.uploadOutcome.result === "unconfirmed") return backend.uploadOutcome;
      const { attachments, ...others } = contentOf(issueId);
      const added = attachment(`new ${attachments.length}`, name);
      backend.contents[issueId] = { ...others, attachments: [...attachments, added] };
      return backend.uploadOutcome;
    }
    case "find_attached_picture": {
      backend.requests.push([command, issueId, payload.name]);
      const { attachments } = contentOf(issueId);
      const found = attachments.find(({ name }) => name === payload.name);
      return found
        ? { id: found.id, mediaId: backend.hasMediaIds ? `media ${found.id}` : null }
        : null;
    }
    case "load_web_links": {
      const webLinks = backend.webLinks[id];
      if (webLinks instanceof Error) throw webLinks.message;
      if (!webLinks) return;
      backend.contents[id] = { ...contentOf(id), webLinks };
      return tellAbout({ issues: [id], lists: [], projects: false });
    }
    case "add_web_link":
    case "remove_web_link": {
      const link = payload.link as unknown as WebLink;
      backend.requests.push([command, issueId, link]);
      await backend.onSend();
      const { webLinks, ...others } = contentOf(issueId);
      const left = (webLinks ?? []).filter(({ id }) => id !== link.id);
      if (command === "add_web_link") {
        const { host } = new URL(link.url);
        left.push({ ...link, id: link.url, host, summary: null, relation: null, app: null });
      }
      backend.contents[issueId] = { ...others, webLinks: left };
      return;
    }
    case "link_types":
      return backend.linkTypes;
    case "add_link":
      backend.requests.push([command, payload.typeId, from, to]);
      return backend.onSend();
    case "remove_link": {
      backend.requests.push([command, issueId, payload.otherId, linkId]);
      await backend.onSend();
      const { links, ...others } = contentOf(issueId);
      backend.contents[issueId] = { ...others, links: links.filter(({ id }) => id !== linkId) };
      return;
    }
  }
  throw new Error(`Unexpected command: ${command}`);
}

export const attachment = (id: string, name: string): Attachment => ({
  id,
  name,
  size: 240_000,
  author: SAM.name,
  authorId: SAM.id,
  created: "2026-11-30T10:00:00Z",
  isImage: name.endsWith(".png"),
  mediaId: null,
});

const FLAG: Field = { id: "customfield_10021", name: "Flagged", type: "choices" };
const IMPEDIMENT = { id: "10019", name: "Impediment" };

/** Like `flag_edit` of the real backend. */
export function flagged(isFlagged: boolean): Edit {
  const [added, removed] = isFlagged ? [[IMPEDIMENT], []] : [[], [IMPEDIMENT]];
  return { field: "entries", value: { ...FLAG, added, removed } };
}

function withEntries(
  before: FieldValue | undefined,
  { type, added, removed }: Extract<Edit, { field: "entries" }>["value"],
): FieldValue | null {
  const kind = type === "people" ? "people" : "choices";
  const entries = before?.kind === kind ? before.content : [];
  const left = entries.filter(({ id }) => !removed.some((entry) => entry.id === id));
  const content = [...left, ...added];
  return content.length > 0 ? { kind, content } : null;
}

/** The reporter has its own place in an issue. */
function reporterIn(edit: Edit) {
  if (edit.field !== "field" || edit.value.id !== "reporter") return;
  const { value } = edit.value;
  return { reporter: value?.kind === "people" ? value.content[0] : null };
}

/** Saves an edit like the real backend does. */
async function save(id: string, edit: Edit) {
  backend.requests.push([id, edit]);
  await backend.onSave();
  const reporter = reporterIn(edit);
  if (edit.field === "entries" && edit.value.id === "fixVersions") {
    for (const release of edit.value.added)
      (backend.lists[`release:${release.id}`] ??= []).push(id);
    for (const release of edit.value.removed) {
      const key = `release:${release.id}`;
      backend.lists[key] = (backend.lists[key] ?? []).filter((other) => other !== id);
    }
  }
  backend.issues = (backend.issues as Issue[]).map((issue) => {
    if (issue.id !== id || ["comment", "commentText", "description"].includes(edit.field))
      return { ...issue };
    if (reporter) return { ...issue, ...reporter };
    if (edit.field === "entries" && edit.value.id === FLAG.id) {
      const impediment = edit.value.added.length > 0;
      return { ...issue, impediment, isFlagged: impediment };
    }
    if (edit.field === "field" || edit.field === "entries") {
      const { id: fieldId } = edit.value;
      if (!(fieldId in issue.others)) return { ...issue };
      const before = issue.others[fieldId] ?? undefined;
      const value = edit.field === "field" ? edit.value.value : withEntries(before, edit.value);
      return { ...issue, others: { ...issue.others, [fieldId]: value } };
    }
    if (edit.field === "watching") {
      const count = issue.watching!.count + (edit.value ? 1 : -1);
      return { ...issue, watching: { isWatching: edit.value, count } };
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
  if (!reporter && (edit.field === "field" || edit.field === "entries")) {
    const { id: fieldId, name, type } = edit.value;
    const content = contentOf(id);
    const others = (content.fields ?? []).filter((field) => field.id !== fieldId);
    const before = content.fields?.find((field) => field.id === fieldId)?.value;
    const value = edit.field === "field" ? edit.value.value : withEntries(before, edit.value);
    const fields = value ? [...others, { id: fieldId, name, type, value }] : others;
    backend.contents[id] = { ...content, fields };
  }
  if (edit.field === "commentText") {
    const { id: commentId, body } = edit.value;
    backend.comments[id] = (backend.comments[id] ?? []).flatMap((comment) => {
      if (comment.id !== commentId) return comment;
      return body ? { ...comment, body, updated: "2026-12-31T10:00:00Z" } : [];
    });
  }
  if (edit.field === "comment") {
    const created = "2026-12-01T10:00:00Z";
    (backend.comments[id] ??= []).push({
      id: `waiting-${backend.nextComment++}`,
      parentId: edit.value.parentId ?? null,
      author: ME,
      created,
      updated: null,
      body: edit.value.body,
      isWaiting: true,
      isInternal: edit.value.audience === "team",
    });
  }
}

/** A text can arrive after the user has switched the account. */
function draftKey(account: string, field: string, id: string) {
  return account === backend.session.account ? `${field} ${id}` : `${account} ${field} ${id}`;
}

function saveDraft(payload: Payload) {
  const { draft } = payload;
  const key = draftKey(payload.account, payload.field, payload.id);
  if (draft && "text" in draft) backend.drafts[key] = draft;
  else delete backend.drafts[key];
}

type Payload = Record<string, string> & {
  edit: Edit;
  issue: NewIssue;
  before?: Edit;
  list: ListId;
  lists: ListId[];
  dashboards: Dashboard[];
  order: KnownStatus[];
  draft: Draft | NewDraft | null;
  isChosen: boolean;
  ids: string[];
  isRead: boolean;
  isOn: boolean;
  onProgress: Channel<number>;
  view: FilterView;
  release: NewRelease;
  change: ReleaseChange;
  error: WindowError;
  edits: IssueEdit[];
};

async function create(
  input: Pick<NewDraft, "summary" | "assignee" | "project"> | null,
  find: () => Creation | null | Promise<Creation | null>,
) {
  backend.unfinished.attempt ??= {};
  const creation = await find();
  if (creation && creation.result !== "unknown") backend.unfinished.attempt = null;
  if (creation?.result !== "created") return creation;
  backend.unfinished.draft = null;
  const { id, key } = creation;
  if (id === null) return creation;

  const assignee = input?.assignee ?? null;
  const isMine = assignee !== null && assignee.id === backend.session.user?.id;
  const project = input?.project ?? null;
  const created = {
    ...issue(id, input?.summary ?? key, "toDo"),
    key,
    assignee,
    isMine,
    project,
    hasCustomers: backend.isCreatedPublic,
  };
  backend.issues = [created, ...(backend.issues as Issue[]).filter((other) => other.id !== id)];
  const lists: ListId[] = [{ kind: "recent" }];
  const recent = backend.lists.recent ?? [];
  backend.lists.recent = [id, ...recent.filter((other) => other !== id)].slice(0, 50);
  if (isMine) lists.push({ kind: "mine" });
  if (project && backend.projects.some((item) => item.id === project.id && item.isChosen)) {
    const list = { kind: "project", id: project.id } as const;
    const ids = (backend.lists[listKey(list)] ??= []);
    if (!ids.includes(id)) ids.push(id);
    lists.push(list);
  }
  await tellAbout({ issues: [id], lists, projects: false });
  return creation;
}

export const OTHER_ACCOUNT = "This belongs to another Jira account.";

/** What the user has made with an account stays saved for it, also after a switch to another. */
const OWN_DATA = [
  "unfinished_fields",
  "read_draft",
  "save_draft",
  "unfinished_issue",
  "save_new_issue",
  "forget_attempt",
  "save_dashboards",
  "save_status_order",
  "save_issues_in_tabs",
  "save_selected_issues",
];

async function answer(command: string, payload: Payload) {
  const isOther = "account" in payload && payload.account !== (backend.session.account ?? "");
  if (command === "show_lists") {
    if (!isOther) backend.visible = payload.lists.map(listKey);
    return;
  }
  if (isOther && !OWN_DATA.includes(command)) throw OTHER_ACCOUNT;
  if (command === "sync_status") return { account: backend.session.account, ...backend.status };
  if (command === "forget_login") return;
  if (command === "log_window_error") {
    backend.windowErrors.push(payload.error);
    return;
  }
  if (command === "read_diagnostics") {
    if (backend.diagnostics instanceof Error) throw backend.diagnostics.message;
    return backend.diagnostics;
  }
  if (command === "read_session") return backend.session;
  if (command === "take_click") {
    const { click } = backend;
    backend.click = null;
    return click;
  }
  const { issues } = backend;
  if (issues instanceof Error) throw issues.message;
  const { id, query, edit, list, url } = payload;
  // Tests can supply existing filters directly. Remember their IDs even after deletion.
  if (command === "save_view" || command === "delete_view") {
    backend.lastFilterId = Math.max(
      backend.lastFilterId,
      ...backend.savedFilters.map((filter) => filter.id),
    );
  }
  switch (command) {
    case "read_list":
      await backend.onReadList();
      return readList(list, issues);
    case "list_states": {
      const chosen = backend.projects.filter(({ isChosen }) => isChosen);
      const filters = backend.jiraFilters.filter(({ isChosen }) => isChosen);
      const keys = [
        ...chosen.flatMap(({ id }) => [`project:${id}`, `releases:${id}`]),
        ...filters.map(({ id }) => `filter:${id}`),
      ];
      const synced = Object.fromEntries(keys.map((key) => [key, SYNCED]));
      return Object.entries({ ...synced, ...backend.states }).map(([key, state]) => {
        // A query can contain more colons.
        const [kind, id] = key.split(/:(.*)/s);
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
      return tellAbout({ issues: [], lists: [{ kind: "inbox" }], projects: false });
    }
    case "list_projects":
      return backend.projects;
    case "create_release":
    case "change_release":
    case "delete_release":
    case "count_unresolved":
      return answerReleases(command, payload);
    case "flag_edit":
      return flagged(Boolean(payload.isFlagged));
    case "has_watching":
      return backend.hasWatching;
    case "list_fields":
      return backend.listFields;
    case "choose_field":
      backend.listFields = backend.listFields.map((field) =>
        field.id === id ? { ...field, isChosen: payload.isChosen } : field,
      );
      return tellAbout({ issues: [], lists: [{ kind: "mine" }], projects: true });
    case "list_filters":
      return backend.jiraFilters;
    case "find_filters":
      if (backend.foundFilters instanceof Error) throw backend.foundFilters.message;
      return backend.foundFilters;
    case "check_query":
      await backend.onCheckQuery(payload.jql);
      return;
    case "choose_filter": {
      const others = backend.jiraFilters.filter((filter) => filter.id !== id);
      const filter = { id, name: payload.name, isChosen: payload.isChosen };
      backend.jiraFilters = [...others, filter];
      return tellAbout({ issues: [], lists: [{ kind: "filter", id }], projects: true });
    }
    case "list_views":
      return backend.savedFilters;
    case "save_view": {
      const savedId = id == null ? ++backend.lastFilterId : Number(id);
      const others = backend.savedFilters.filter((filter) => filter.id !== savedId);
      if (id != null && others.length === backend.savedFilters.length) {
        throw "This filter does not exist any more.";
      }
      // The database only keeps text.
      const view = JSON.parse(JSON.stringify(payload.view));
      backend.savedFilters = [...others, { id: savedId, name: payload.name, view }];
      return savedId;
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
      if (!isOther) backend.dashboards = JSON.parse(JSON.stringify(payload.dashboards));
      return;
    case "list_statuses":
      if (backend.statusesError !== undefined) throw backend.statusesError;
      return backend.statuses;
    case "read_status_order":
      return backend.statusOrder;
    case "save_status_order":
      await backend.onSave();
      if (!isOther) backend.statusOrder = JSON.parse(JSON.stringify(payload.order));
      return;
    case "check_site": {
      const problem = await backend.onCheckSite();
      if (problem) throw problem;
      return `https://${payload.site}.atlassian.net`;
    }
    case "uses_token":
      return payload.token === backend.token;
    case "check_login": {
      const { site, email, token, tokenExpires } = payload;
      backend.logins.push({ site, email, token, tokenExpires });
      const problem = await backend.onCheckLogin();
      if (problem) throw problem;
      const isOther = backend.session.account !== backend.nextSession.account;
      const { waiting, rejected } = backend.changes;
      return isOther && backend.session.account ? waiting + rejected.length : 0;
    }
    case "log_in":
      backend.session = backend.nextSession;
      return tellSession();
    case "log_out":
      backend.session = {
        ...SESSION,
        account: null,
        user: null,
        login: "missing",
        site: null,
        email: null,
      };
      return tellSession();
    case "about":
      return { version: "0.1.0", database: "/Users/demo/fettle.db", canUpdate: backend.canUpdate };
    case "read_autostart": {
      const { autostart } = backend;
      await backend.onReadAutostart();
      return autostart;
    }
    case "set_autostart":
      return (backend.autostart = backend.onSetAutostart(payload.isOn));
    case "find_update":
      backend.updateChecks++;
      if (backend.newVersion instanceof Error) throw backend.newVersion.message;
      return backend.newVersion;
    case "download_update":
      return backend.onDownload((percentage) => payload.onProgress.onmessage(percentage));
    case "install_update":
      return backend.onInstall();
    case "read_board": {
      if (list.kind === "project") return backend.projectBoards[list.id] ?? null;
      return backend.boards.find((board) => list.kind === "board" && board.id === list.id) ?? null;
    }
    case "choose_project":
      backend.projects = backend.projects.map((project) =>
        project.id === id ? { ...project, isChosen: payload.isChosen } : project,
      );
      return tellAbout({ issues: [], lists: [{ kind: "project", id }], projects: true });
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
    case "field_options":
    case "options_for_new":
      return (
        backend.options[`${id}/${payload.fieldId}`] ?? backend.options[payload.fieldId] ?? null
      );
    case "find_field_options":
    case "find_options_for_new":
      return backend.onFindOptions(query);
    case "read_issue":
      return readIssue(id, issues);
    case "read_issue_row":
      return issues.find((issue) => issue.id === id) ?? null;
    case "read_issue_rows":
      return rowsWith(
        payload.fieldId,
        issues,
        payload.ids,
        ({ id }) => !backend.unknownValues.has(id),
      );
    case "find_issue_rows":
      if (backend.jira instanceof Error) throw backend.jira.message;
      return rowsWith(payload.fieldId, issues, payload.ids, () => true);
    case "forms_of":
      return payload.ids.map((id) => ({
        issueIds: [id],
        fields: backend.notLoaded.has(id) ? null : contentOf(id).form!.fields,
      }));
    case "transitions_of":
      return payload.ids.map((id) => ({
        issueId: id,
        transitions:
          readIssue(id, issues)?.transitions?.map((way) => ({ ...way, id: way.to.id })) ?? null,
      }));
    case "load_transitions":
      if (backend.loadError) throw backend.loadError;
      backend.loaded.push(payload.ids.join(" "));
      for (const id of payload.ids) backend.notLoaded.delete(id);
      return backend.onLoad();
    case "load_issue":
      if (backend.loadError) throw backend.loadError;
      backend.loaded.push(id);
      backend.notLoaded.delete(id);
      return backend.onLoad();
    case "load_tabs":
      backend.askedForTabs.push(id);
      return;
    case "keep_issue":
      backend.kept.push(id);
      return;
    case "save_issues_in_tabs":
      if (!isOther) backend.inTabs = payload.ids;
      return;
    case "list_changes":
      return backend.changes;
    case "change_issue":
      if (JSON.stringify(edit.value).includes("Too much")) throw "The disk is full";
      backend.before.push(payload.before);
      return save(id, edit);
    case "change_several_issues":
      if (JSON.stringify(payload.edits).includes("Too much")) throw "The disk is full";
      for (const { id, edit, before } of payload.edits) {
        backend.before.push(before);
        await save(id, edit);
      }
      return;
    case "save_selected_issues":
      if (!isOther) backend.selected = payload.ids;
      return;
    case "expect_editable":
      if (backend.textWaiting) throw backend.textWaiting;
      return;
    case "retry_changes": {
      backend.requests.push([command, payload.ids]);
      const ids = new Set(payload.ids.map(Number));
      const { rejected, waiting } = backend.changes;
      const others = rejected.filter((change) => !ids.has(change.id));
      backend.changes = { waiting: waiting + rejected.length - others.length, rejected: others };
      return;
    }
    case "retry_change":
    case "discard_change": {
      backend.requests.push([command, id]);
      const { rejected, waiting } = backend.changes;
      const target = rejected.find((change) => change.id === Number(id));
      if (!target) return;
      let count = waiting;
      if (command === "retry_change") {
        // Another retry of the same field replaces the waiting edit, except for comments and labels.
        const { field } = target.edit;
        const key = `${target.issueId} ${field}`;
        if (field === "comment" || field === "labels" || !backend.retriedFields.has(key)) count++;
        backend.retriedFields.add(key);
      }
      backend.changes = {
        waiting: count,
        rejected: rejected.filter((change) => change !== target),
      };
      return;
    }
    case "assignable_people":
    case "people_in_project":
      return backend.session.user ? [backend.session.user, SAM] : [];
    case "find_people":
    case "find_people_in_project":
      return backend.onFindPeople(query);
    case "list_priorities":
      return backend.priorities;
    case "list_labels":
      return ["kitchen", "urgent"];
    case "possible_parents":
      return issues.filter(
        (issue) => issue.id !== id && issue.summary.toLowerCase().includes(query.toLowerCase()),
      );
    case "unfinished_fields":
      if (backend.draftError) throw backend.draftError;
      return Object.keys(backend.drafts).flatMap((key) => {
        const [field] = key.split(" ");
        return key === draftKey(payload.account, field, id) ? field : [];
      });
    case "read_draft":
      if (backend.draftError) throw backend.draftError;
      return backend.drafts[draftKey(payload.account, payload.field, payload.id)] ?? null;
    case "save_draft":
      await backend.onSaveDraft();
      if (backend.draftError) throw backend.draftError;
      saveDraft(payload);
      return;
    case "unfinished_issue":
      if (backend.draftError) throw backend.draftError;
      return isOther ? { draft: null, attempt: null } : backend.unfinished;
    case "save_new_issue":
      if (backend.draftError) throw backend.draftError;
      if (!isOther) backend.unfinished.draft = payload.draft;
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
    case "parents_in_project":
      return issues.filter(({ summary }) => summary.toLowerCase().includes(query.toLowerCase()));
    case "create_issue":
      if (backend.unfinished.attempt && !payload.isAgain) {
        throw "Fettle has already sent a new issue.";
      }
      if (!backend.unfinished.attempt && payload.draft) {
        if (backend.draftError) throw backend.draftError;
        backend.unfinished.draft = payload.draft;
      }
      return create(payload.issue, async () => {
        const found = payload.isAgain ? await backend.onFindCreated() : null;
        if (found) return found;
        backend.requests.push(payload.issue);
        return backend.onCreate();
      });
    case "find_created_issue":
      if (!backend.unfinished.attempt) return null;
      return create(backend.unfinished.draft as NewDraft | null, backend.onFindCreated);
    case "forget_attempt":
      if (backend.draftError) throw backend.draftError;
      if (!isOther) backend.unfinished.attempt = null;
      return;
    case "project_url": {
      const project = backend.projects.find((project) => project.id === id);
      if (!project || !backend.session.site) throw "This project is no longer in Jira.";
      return `${backend.session.site}/browse/${project.key}`;
    }
    case "issue_url":
      return `https://example.atlassian.net/browse/DEMO-${id}`;
    case "plugin:opener|open_url":
      backend.opened.push(url);
      return;
    case "search_issues": {
      if (query === "broken") throw "The disk is full";
      if (query === "tea tins") return new Promise(() => {});
      const matches = finder(query);
      return issues.filter(({ key, summary }) => matches(`${key} ${summary}`));
    }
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
    // Chromium returns a promise, which an effect must not return in turn.
    Element.prototype.scrollIntoView = async () => {};
    Object.defineProperty(Element.prototype, "scrollHeight", { value: 1_000_000 });
    Element.prototype.scrollTo = function (this: Element, options) {
      this.scrollTop = (options as unknown as ScrollToOptions).top ?? 0;
      this.dispatchEvent(new Event("scroll"));
    };
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    // jsdom loads no images.
    HTMLImageElement.prototype.decode = async () => {};
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { value: 640 });
    Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { value: 400 });
    URL.createObjectURL = (file) => `blob:${(file as File).name}`;
    URL.revokeObjectURL = () => {};
    HTMLElement.prototype.showPopover = function () {
      this.style.display = "block";
    };
    const focusedBefore = new WeakMap<HTMLDialogElement, Element | null>();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
      focusedBefore.set(this, document.activeElement);
      this.querySelector<HTMLElement>("input, textarea, button")?.focus();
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
    Object.assign(backend, freshBackend());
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
  /** Whose sync it was, if not of the account in `session`. */
  account?: string;
  status?: typeof backend.status;
  changed?: Partial<SyncEvent["changed"]>;
}

export function finishSync({ account, status, changed }: Finished) {
  const all = { issues: [], lists: [], projects: false, ...changed };
  const session = account === undefined ? undefined : { ...backend.session, account };
  return act(() => tellAbout(changed === null ? null : all, status, session));
}

/** Tells the window that the login is different now. */
export function changeSession(change: Partial<Session>) {
  backend.session = { ...backend.session, ...change };
  return act(tellSession);
}

/** Renders the window and waits for the first list. */
export async function renderApp() {
  const user = userEvent.setup();
  render(<App />);
  await screen.findAllByRole("option");
  return user;
}

/** Opens DEMO-2. */
export async function openIssue() {
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByRole("textbox", { name: "Add a comment" });
  return user;
}

export const selected = () => screen.getByRole("option", { selected: true }).textContent;

/** What the browser reports for files that are dragged or pasted. */
export const transfer = (files: File[], text = "") => ({
  types: text ? ["text/plain", "Files"] : ["Files"],
  getData: (type: string) => (type === "text/plain" ? text : ""),
  items: files.map((file) => ({ kind: "file", getAsFile: () => file })),
});

/** A promise that the test decides about. */
export function pause() {
  let resume = () => {};
  const promise = new Promise<void>((resolve) => (resume = resolve));
  return { promise, resume: () => act(async () => resume()) };
}
