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
  Draft,
  Edit,
  Issue,
  IssueDetails,
  ListId,
  LinkType,
  ListState,
  Priority,
  ProjectChoice,
  Status,
  SyncEvent,
  SyncStatus,
  Transition,
} from "./backend";
import type { AdfNode } from "./shared/RichText";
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

export const text = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/** What the backend has saved. Every test starts with fresh data and changes what it needs. */
export const backend = {
  /** Every saved issue, or why the database cannot be read. */
  issues: ISSUES as Issue[] | Error,
  /** The issues of every list except "My issues", by `listKey`. */
  lists: {} as Record<string, string[]>,
  states: {} as Record<string, ListState>,
  projects: [] as ProjectChoice[],
  boards: [] as Board[],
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
  /** By field and issue ID. */
  drafts: {} as Record<string, Draft>,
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
  /** Every edit, retry and discard the app has asked for. */
  requests: [] as unknown[],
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
        : text(`Description ${id}`),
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
      upload = { issueId, name: payload.name, content: "" };
      return 1;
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
      author: ME.name,
      created,
      body: text(edit.value),
      isWaiting: true,
    });
  }
}

type Payload = Record<string, string> & {
  edit: Edit;
  before?: Edit;
  list: ListId;
  draft: Draft | null;
  isChosen: boolean;
  onProgress: Channel<number>;
};

async function answer(command: string, payload: Payload) {
  if (command === "sync_status") return backend.status;
  if (command === "show_list") return;
  const { issues } = backend;
  if (issues instanceof Error) throw issues.message;
  const { id, query, edit, list, url, field, draft } = payload;
  switch (command) {
    case "read_list":
      return readList(list, issues);
    case "list_states": {
      const chosen = backend.projects.filter(({ isChosen }) => isChosen);
      const synced = Object.fromEntries(chosen.map(({ id }) => [`project:${id}`, SYNCED]));
      return Object.entries({ ...synced, ...backend.states }).map(([key, state]) => {
        const [kind, id] = key.split(":");
        return [id === undefined ? { kind } : { kind, id }, state];
      });
    }
    case "list_projects":
      return backend.projects;
    case "read_board":
      return backend.boards.find((board) => board.id === id) ?? null;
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
      if (edit.value === "Too much") throw "The disk is full";
      backend.before.push(payload.before);
      return save(id, edit);
    case "retry_change":
    case "discard_change":
      backend.requests.push([command, id]);
      backend.changes = { waiting: 0, rejected: backend.changes.rejected.slice(1) };
      return;
    case "assignable_people":
      return [ME, SAM];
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
      if (draft) backend.drafts[`${field} ${id}`] = draft;
      else delete backend.drafts[`${field} ${id}`];
      return;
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
  beforeAll(() => {
    // jsdom has no layout, no dialogs and no media queries.
    Object.defineProperty(Element.prototype, "clientHeight", { value: 600 });
    Object.defineProperty(Element.prototype, "clientWidth", { value: 800 });
    Element.prototype.scrollIntoView = () => {};
    Object.defineProperty(Element.prototype, "scrollHeight", { value: 1_000_000 });
    Element.prototype.scrollTo = function (this: Element, options) {
      this.scrollTop = (options as unknown as ScrollToOptions).top ?? 0;
      this.dispatchEvent(new Event("scroll"));
    } as Element["scrollTo"];
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
      this.querySelector<HTMLElement>("input, button")?.focus();
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    window.matchMedia = () =>
      Object.assign(new EventTarget(), { matches: isNarrow }) as MediaQueryList;
  });

  beforeEach(() => {
    isNarrow = false;
    localStorage.clear();
    Object.assign(backend, {
      issues: ISSUES,
      lists: {},
      states: {},
      projects: [],
      boards: [],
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
      before: [],
      transitions: STATUSES.map((to) => ({ to, needsInput: false, resolutions: [], hasUnknownForm: false })),
      notLoaded: new Set(),
      loadError: undefined,
      draftError: undefined,
      onLoad: (): unknown => undefined,
      onSave: (): unknown => undefined,
      onSaveDraft: (): unknown => undefined,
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

/** Renders the window and waits for the first list. */
export async function renderApp() {
  const user = userEvent.setup();
  render(<App />);
  await screen.findAllByRole("option");
  return user;
}

export const selected = () => screen.getByRole("option", { selected: true }).textContent;
