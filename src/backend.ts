// The interface to the Rust commands. See `src-tauri/src/commands.rs` for the other side.
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, type Theme } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Arrangement } from "./lists/arrange";
import type { Filter } from "./shared/filter";
import type { AdfNode } from "./shared/RichText";

export type StatusCategory = "toDo" | "inProgress" | "done";

export interface Status {
  id: string;
  /** The name in the user's language. Use `category` for decisions. Only `StatusIcon` looks for a
   * backlog in it. */
  name: string;
  category: StatusCategory;
}

/** Every status with this name and category counts as the same one. */
export interface KnownStatus {
  name: string;
  category: StatusCategory;
  /**
   * Where it stands in the workflow. Differs from the category for a backlog that Jira counts as in
   * progress.
   */
  stage: StatusCategory;
  ids: string[];
}

export interface Person {
  id: string;
  name: string;
}

export interface Priority {
  id: string;
  name: string;
}

/** The type of an issue, such as bug or story. */
export interface Kind {
  id: string;
  name: string;
  isSubtask: boolean;
}

export interface Parent {
  id: string;
  key: string;
  summary: string;
}

export interface Project {
  id: string;
  key: string;
  name: string;
}

/** Why an issue is finished, such as "Fixed" or "Won't do". */
export interface Resolution {
  id: string;
  name: string;
}

export interface Watching {
  /** Whether the user watches the issue. */
  isWatching: boolean;
  /** How many people do, including the user. */
  count: number;
}

export interface Issue {
  id: string;
  key: string;
  summary: string;
  status: Status;
  priority: Priority | null;
  assignee: Person | null;
  updated: string;
  isMine: boolean;
  /** Someone has marked it as an impediment in Jira. */
  isFlagged: boolean;
  /**
   * Whether the option for an impediment is chosen, see `flagEdit`. `null` when Jira does not let the
   * user change it, or when Fettle does not know for certain.
   */
  impediment: boolean | null;
  kind: Kind | null;
  labels: string[];
  parent: Parent | null;
  /** A day like "2027-01-31". */
  due: string | null;
  reporter: Person | null;
  /** Who has written it, which can be someone else. `null` when Fettle does not know. */
  creator: Person | null;
  created: string | null;
  project: Project | null;
  /**
   * Whether the priority and everything from `kind` on are known. Issues saved by an older version
   * of Fettle get them with the next sync. Until then, these fields cannot be edited.
   */
  isComplete: boolean;
  /** Whether customers can read comments, see `Audience`. `null` when Fettle does not know. */
  hasCustomers: boolean | null;
  /** `null` when Fettle does not know, or when nobody can watch issues on this site. */
  watching: Watching | null;
  /**
   * What the fields contain that the user has chosen for lists, by ID. `null` when a field is empty,
   * and missing while it is not loaded. See `valueIn`.
   */
  others: Record<string, FieldValue | null>;
}

export interface IssueDetails extends Issue {
  /**
   * The `updated` time of the version that the description and comments belong to. `null` when they
   * are not loaded, which is not the same as empty. Unless it equals `updated`, they are outdated
   * and must not be edited. `loadIssue` loads them.
   */
  detailsFrom: string | null;
  description: AdfNode | null;
  /** The status changes Jira allows. `null` when they are not loaded, see `loadIssue`. */
  transitions: Transition[] | null;
  /** The latest comments, oldest first. */
  comments: Comment[];
  /** The number of all comments, including those that are not in `comments`. See `allComments`. */
  commentCount: number;
  ownComments: OwnComments;
  /** `null` when it is not loaded, which is not the same as empty. `loadIssue` loads it. */
  content: Content | null;
  /**
   * The first one also has all fields that are in none of them. `null` when they are not loaded.
   * `loadTabs` loads them.
   */
  tabs: FieldTab[] | null;
}

/** One of the tabs over which Jira's own page of an issue spreads the fields. */
export interface FieldTab {
  name: string;
  /** The IDs of its fields, in the order of Jira. */
  fields: string[];
}

/** Everything on the page of an issue that is not text. */
export interface Content {
  attachments: Attachment[];
  links: Link[];
  /** `null` until `loadWebLinks` has loaded them once. */
  webLinks: WebLink[] | null;
  subtasks: LinkedIssue[];
  /** All filled fields that have no place of their own. `null` when they are not loaded. */
  fields: FilledField[] | null;
  /**
   * What the user can change of these fields, and whether of the reporter. `null` when it is not
   * loaded, because only `loadIssue` asks.
   */
  form: Form | null;
  /** `null` when they are not loaded, because only `loadIssue` asks. See `OwnComments`. */
  rights: CommentRights | null;
  /** Which attachments Jira allows the user to delete. `null` when it is not loaded. */
  deletable: "all" | "own" | "none" | null;
}

/** A field that Fettle only knows by its type, such as one that a team has added. */
export interface Field {
  id: string;
  /** Several fields can have the same one. */
  name: string;
  type: FieldType;
}

/** A field of the site that lists can show, sort and filter by. */
export interface ListField extends Field {
  /** Only the issues of this project have it. `null` when it is not limited to one. */
  projectId: string | null;
  isChosen: boolean;
}

export interface FilledField extends Field {
  value: FieldValue;
}

/** What the user can change in an issue. */
export interface Form {
  fields: FormField[];
  /** Whether there is anything to change at all, also in fields that have their own place. */
  canEdit: boolean;
  /**
   * Belongs to another issue of the same project and type, which can have other rules. `loadIssue`
   * loads the one of the issue itself.
   */
  isGeneral: boolean;
}

export interface FormField extends Field {
  /** It must not be empty. */
  isRequired: boolean;
}

export type FieldType =
  | "text"
  | "longText"
  | "number"
  | "date"
  | "dateTime"
  | "url"
  | "person"
  | "people"
  | "choice"
  | "choices"
  /** An option and one of the options below it. */
  | "cascade"
  | "labels"
  | "group"
  | "groups"
  | "version"
  | "versions"
  | "components"
  | "project"
  | "sprint"
  | "team"
  | "timeTracking"
  /** Fettle can only show it. */
  | "other";

export type FieldValue =
  | { kind: "text" | "url"; content: string }
  | { kind: "longText"; content: AdfNode }
  | { kind: "number"; content: number }
  /** A day like "2027-01-31". */
  | { kind: "date"; content: string }
  | { kind: "time"; content: string }
  | { kind: "people"; content: Person[] }
  | { kind: "choices"; content: Choice[] }
  | { kind: "timeTracking"; content: TimeTracking }
  /** Only Jira can show it. */
  | { kind: "unreadable" };

export interface Choice {
  id: string;
  name: string;
}

/** What the user can choose for a field. */
export interface FieldOption extends Choice {
  /** Only in a cascade. */
  below?: Choice[];
  /** Only for versions. */
  isReleased?: boolean;
}

/** Like "2d 4h". */
export interface TimeTracking {
  estimate: string | null;
  remaining: string | null;
  spent: string | null;
}

export interface Attachment {
  id: string;
  name: string;
  /** In bytes. */
  size: number;
  author: string | null;
  authorId: string | null;
  created: string;
  /** Whether the window can show it, see `imageUrl`. */
  isImage: boolean;
  /** How texts refer to it. `null` until Fettle has found out. */
  mediaId: string | null;
}

export interface Link {
  id: string;
  /** What this issue does to the other one, such as "is blocked by". */
  relation: string;
  issue: LinkedIssue;
}

export type LinkedIssue = Pick<Issue, "id" | "key" | "summary" | "status">;

/** A link to a page outside of Jira. Its texts come from others and can say anything. */
export interface WebLink {
  id: string;
  /** Always `http` or `https`. */
  url: string;
  /** The website that it really leads to. */
  host: string;
  title: string;
  summary: string | null;
  /** What the page has to do with the issue, such as "mentioned in". Only apps say so. */
  relation: string | null;
  /** The name of the app that has added it. `null` for a person. */
  app: string | null;
}

/** A way to link two issues. */
export interface LinkType {
  id: string;
  /** What the first issue does to the second one, such as "blocks". */
  outward: string;
  /** The other way round, such as "is blocked by". */
  inward: string;
}

export interface Transition {
  to: Status;
  /** Jira requires something that Fettle cannot fill in, which only works in the browser. */
  needsInput: boolean;
  /** Jira requires one of these to be sent along. Empty when it does not ask for a resolution. */
  resolutions: Resolution[];
  /** What else Jira requires and the issue does not have yet. */
  fields: FormField[];
  /**
   * What else the user can fill in, as long as the issue does not have it yet. `null` when an older
   * version of Fettle has saved the transition.
   */
  optional: FormField[] | null;
  /**
   * Jira shows a form whose fields are not known yet. `loadIssue` finds out, after that
   * everything else can be trusted.
   */
  hasUnknownForm: boolean;
}

export interface Comment {
  id: string;
  /** The first comment of the thread that this one replies to. `null` when it is no reply. */
  parentId: string | null;
  author: Person | null;
  created: string;
  /** `null` until Jira has it. */
  updated: string | null;
  body: AdfNode;
  /** Jira does not have it yet. */
  isWaiting: boolean;
  /** Only the team can read it, and not the customers of the service project. */
  isInternal: boolean;
}

/** What Jira allows the user to do with their own comments. */
export interface CommentRights {
  canEdit: boolean;
  canDelete: boolean;
}

export interface OwnComments extends CommentRights {
  /** The author to look for. */
  userId: string;
  /**
   * What Jira does not have yet. `comments` has it already, but those that `allComments` returns do
   * not.
   */
  edits: CommentText[];
}

/** What becomes of a comment that Jira has. */
export interface CommentText {
  id: string;
  /** `null` deletes the comment. */
  body: AdfNode | null;
  /** Fettle asks before a text for the team goes into a comment that has become public. */
  isInternal: boolean;
}

/** Everything that someone has changed at once. */
export interface HistoryEntry {
  id: string;
  author: Person | null;
  created: string;
  items: HistoryItem[];
}

export interface HistoryItem {
  /** The name in Jira's history, which can differ from the one of the field, such as "duedate". */
  field: string;
  /** `null` when the field had no value. */
  from: HistoryValue | null;
  to: HistoryValue | null;
}

export interface HistoryValue {
  /** `null` for texts and numbers. A day or a time is only here in a format of its own. */
  id: string | null;
  text: string;
}

/** Who can read a comment in a service project. */
export type Audience = "team" | "customers";

export interface NewComment {
  body: AdfNode;
  /** When it is missing and there are customers, only the team can read the comment. */
  audience?: Audience;
  /** The first comment of the thread that this one replies to. */
  parentId?: string;
}

/** `resolution` and `fields` are for what the `Transition` asks for. */
export interface NewStatus extends Status {
  resolution?: Resolution;
  fields?: FilledField[];
}

export type Edit =
  | { field: "status"; value: NewStatus }
  | { field: "assignee"; value: Person | null }
  | { field: "comment"; value: NewComment }
  | { field: "commentText"; value: CommentText }
  | { field: "summary"; value: string }
  | { field: "description"; value: AdfNode | null }
  | { field: "priority"; value: Priority | null }
  /** Only what the user has changed, so that labels added by others stay. */
  | { field: "labels"; value: { added: string[]; removed: string[] } }
  | { field: "due"; value: string | null }
  | { field: "parent"; value: Parent | null }
  | { field: "watching"; value: boolean }
  /** A field that Fettle only knows by its type, or the reporter. `null` empties it. */
  | { field: "field"; value: Field & { value: FieldValue | null } }
  /** The same for a field with several values. Only what the user has changed, like for labels. */
  | { field: "entries"; value: Field & { added: Choice[]; removed: Choice[] } };

/**
 * "summary", "description", "comment", the ID of a field with a long text, or what `statusForm`,
 * `replyTo` or `editOf` in `drafts.ts` returns.
 */
export type DraftField = string;

/** A text or the form of a status that the user has not finished yet. */
export interface Draft {
  /** Without formatting. */
  text: string;
  /** The text of a description or comment. Missing when an older version of Fettle has saved it. */
  document?: AdfNode | null;
  /** Only for a comment in a service project. */
  audience?: Audience;
  /** Only for the form of a status, which has no text. */
  status?: NewStatus;
  /**
   * What the issue had in the fields of this form when the user first opened it. Missing when an
   * older version of Fettle has saved it.
   */
  base?: FilledField[];
  /**
   * What the field contained when the user began to write. `null` for a new comment. For the form of a
   * status, the rejected change that it started with.
   */
  before: Edit | null;
}

/** A list of issues that Fettle keeps up to date. */
export type ListId =
  /** Assigned to the user. */
  | { kind: "mine" }
  /** Every running sprint that contains an issue of the user. */
  | { kind: "sprint" }
  /** What others have done lately, see `readInbox`. */
  | { kind: "inbox" }
  /** Opened lately through the search, a key or a link. */
  | { kind: "recent" }
  | { kind: "project"; id: string }
  | { kind: "board"; id: string }
  /** What a filter that is saved in Jira finds, in its own order. */
  | { kind: "filter"; id: string }
  /** What a JQL query finds, in its own order. The query is the ID, and empty until there is one. */
  | { kind: "query"; id: string }
  /** The releases of a project. It has a state but no issues, see `ProjectChoice`. */
  | { kind: "releases"; id: string }
  /** Every issue with this fix version, however long ago it was done. */
  | { kind: "release"; id: string };

export interface ListState {
  /** The last time the whole list was compared with Jira. */
  synced: string | null;
  isLoading: boolean;
  /** Why the list could not be loaded. The saved issues are still there. */
  error: string | null;
  /** Jira has more issues than Fettle loads. */
  isShortened: boolean;
}

export interface IssueList {
  issues: Issue[];
  state: ListState;
}

/** An issue with what others have done to it lately, oldest first. */
export interface InboxItem {
  issue: Issue;
  events: NewsEvent[];
}

export type ChangedField =
  | "status"
  | "priority"
  | "due"
  | "summary"
  | "description"
  | "attachment"
  | "sprint";

/** Something that someone else has done. */
export type NewsEvent = {
  id: string;
  created: string;
  /** `null` when Jira does not tell. */
  author: Person | null;
  /** Whether it is meant for the user, instead of only being good to know. */
  isForUser: boolean;
  isRead: boolean;
} &
  /** `userAs` is a field for people that names the user from the start, such as a reviewer. */
  (
    | { kind: "created"; assignsUser: boolean; mentionsUser: boolean; userAs: string | null }
    /** `text` is the beginning, without formatting. */
    | { kind: "comment"; commentId: string; text: string; mentionsUser: boolean }
    /** The description names the user now. */
    | { kind: "mentioned" }
    | { kind: "assigned"; to: string | null; toUser: boolean; fromUser: boolean }
    /** `null` when the field was or is empty. Both are `null` for a description. */
    | { kind: "changed"; field: ChangedField; from: string | null; to: string | null }
    /** Someone has entered the user in this field for people. */
    | { kind: "entered"; field: string }
    /**
     * A field that the user has chosen for lists. `to` is `null` when it is empty now or too
     * complicated for one line.
     */
    | { kind: "fieldChanged"; field: string; to: string | null }
  );

export interface ProjectChoice extends Project {
  /** Whether the user wants to see it in Fettle. */
  isChosen: boolean;
  boards: Board[];
  /** In the order of Jira, usually the oldest first. */
  releases: Release[];
}

/** What Jira calls a version of a project. */
export interface Release {
  id: string;
  projectId: string;
  name: string;
  /** Plain text, empty when there is none. */
  description: string;
  /** Like "2027-01-31". */
  start: string | null;
  /** The day of the release, or the one that is planned. */
  date: string | null;
  isReleased: boolean;
  /** Archived releases keep whether they were released. */
  isArchived: boolean;
  /** How many it has in Jira. */
  issues: ReleaseIssues;
}

export interface ReleaseIssues {
  toDo: number;
  inProgress: number;
  done: number;
}

export type NewRelease = Pick<Release, "name" | "description" | "start" | "date">;

/** What is missing stays as it is. */
export interface ReleaseChange extends Partial<NewRelease> {
  isReleased?: boolean;
  isArchived?: boolean;
  /** The ID of the release that gets the unresolved issues of a finished one. */
  moveOpenTo?: string;
}

/** A filter that is saved in Jira. */
export interface FilterChoice {
  id: string;
  name: string;
  /** Whether the user wants to see it in Fettle. */
  isChosen: boolean;
}

/** A filter that is saved in Fettle. */
export interface SavedFilter {
  id: number;
  name: string;
  view: FilterView;
}

/** A list or board, and how the user looks at it. */
export interface FilterView {
  list: ListId;
  filter: Filter;
  /** Missing for the boards of Jira. */
  arrangement?: Arrangement;
  /** What the filter contains only as an ID, see `Memory.names`. */
  names: Record<string, string>;
}

/** Several lists on one page. */
export interface Dashboard {
  id: string;
  name: string;
  /** From top to bottom, in each column. */
  columns: Tile[][];
}

/** A list on a dashboard. */
export interface Tile {
  source: Source;
  /** Instead of the name of the list. */
  name?: string;
  /** The most issues it shows. */
  rows: number;
}

/** "saved" is a filter that is saved in Fettle. */
export type Source = ListId | { kind: "saved"; id: number };

export interface Session {
  /** Whose data is saved on this Mac, also when the login does not work any more. */
  account: string | null;
  user: Person | null;
  login:
    /** The Keychain has not answered yet. */
    | "unknown"
    | "missing"
    /** The Keychain or the environment variables could not be used. `SyncStatus` says why. */
    | "failed"
    | "keychain"
    | "environment"
    | "demo";
  site: string | null;
  email: string | null;
  /** The last day of the API token, like "2027-01-31", if the user has said it. */
  tokenExpires: string | null;
  /** Jira does not accept the login any more. */
  isRejected: boolean;
}

/** Why a login does not work. */
export interface LoginProblem {
  /** What the user has to correct. Jira does not say which of the email and the token is wrong. */
  field: "site" | "token" | null;
  message: string;
}

export interface About {
  version: string;
  /** Where the database is. */
  database: string;
  /** Only a release can. */
  canUpdate: boolean;
}

export interface NewVersion {
  version: string;
  /** What is new: paragraphs, and lines that start with "- ". */
  notes: string;
}

export interface Board {
  id: string;
  name: string;
  projectId: string;
  kind: "scrum" | "kanban";
  /** From left to right. `null` until the board is opened for the first time. */
  columns: Column[] | null;
  /** The running sprints of a Scrum board. */
  sprints: Sprint[];
  /** `null` when Jira shows the board without them. */
  swimlanes: Swimlanes | null;
}

/** How Jira divides a board into rows that go across its columns. */
export type Swimlanes =
  /** `rest` names the lane for the issues that are in none of the others. */
  | { by: "queries"; lanes: { id: string; name: string; issueIds: string[] }[]; rest: string }
  | { by: "assignee"; unassignedFirst: boolean }
  /** With "story", subtasks are with the issue that they belong to. */
  | { by: "story" | "epic" | "project" };

export interface Column {
  name: string;
  /** Can be empty, and can be several. */
  statusIds: string[];
}

export interface Sprint {
  id: string;
  name: string;
  /** Which issues of the board belong to it. */
  issueIds: string[];
  isShortened: boolean;
}

export interface RejectedChange {
  id: number;
  issueId: string;
  issueKey: string;
  edit: Edit;
  /** What the field contained when the user changed it. `null` for comments and labels. */
  before: Edit | null;
  reason: string;
  /** Someone else changed the same field, so trying again would replace their change. */
  isConflict: boolean;
  /** Jira only accepts this status together with a resolution or fields, see `Transition`. */
  isIncomplete: boolean;
  /**
   * Jira has the comment already, but without its formatting, or may have it. Another one could
   * repeat it.
   */
  hasArrived: boolean;
  /** What someone else has made of the comment that the user wanted to change. */
  inJira?: Extract<Edit, { field: "commentText" }>;
}

export interface Changes {
  /** The number of changes that still have to be sent. */
  waiting: number;
  rejected: RejectedChange[];
}

/** A type of issue that the user can create in a project. */
export interface CreateType extends Kind {
  /**
   * An issue belongs below one of the next higher level: subtasks have -1, stories and tasks 0,
   * epics 1. `null` when Jira does not tell.
   */
  level: number | null;
}

/** The fields of a new issue that have a place of their own. */
export type CreateField = "summary" | "description" | "assignee" | "priority" | "labels" | "parent";

/** What Jira asks for when the user creates an issue of a certain type in a project. */
export interface CreateForm {
  fields: CreateField[];
  /** Those of `fields` that Jira requires, unless it fills them in with a value it does not tell. */
  required: CreateField[];
  /** The priorities of this project. Empty when Jira does not list them. */
  priorities: Priority[];
  /** Everything else that Fettle can fill in, by name. */
  others: FormField[];
  /**
   * What Jira fills in when the user does not, by the ID of the field. Only for the description, the
   * priority and `others`, and only if Jira tells the value.
   */
  defaults: Record<string, FieldValue>;
  /** The names of required fields that Fettle cannot fill in. */
  unsupported: string[];
  /** Has to be sent along with the issue. */
  needsReporter: boolean;
  /** Whether customers can see the issues of the project. `null` when Jira does not tell. */
  hasCustomers: boolean | null;
}

/** Leave out what is not on the form. */
export interface NewIssue {
  project: Project;
  kind: Kind;
  summary: string;
  description: AdfNode | null;
  assignee: Person | null;
  priority: Priority | null;
  labels: string[];
  parent: Parent | null;
  /** All others that have a value. */
  fields: FilledField[];
  /** Fields of the type "choice" that stay empty although Jira has a default value for them. */
  emptied: Field[];
  needsReporter: boolean;
}

/** What became of a new issue. */
export type Creation =
  /** Without an ID, Fettle could not load it yet. */
  | { result: "created"; key: string; id: string | null }
  /** `fields` has the reasons for single fields, by their name in Jira. `reason` can be empty. */
  | { result: "refused"; reason: string; fields: Record<string, string> }
  /** The response got lost, so Jira may have the issue. */
  | { result: "unknown"; reason: string };

export interface SyncStatus {
  /** Whose sync this is. `null` before it is known. */
  account: string | null;
  lastSync: string | null;
  /** Why the latest sync failed. */
  error: string | null;
}

export interface SyncEvent {
  /** Whose data is different. `null` when it could be anybody's. */
  account: string | null;
  /** Can still be about another account, just after a switch. */
  status: SyncStatus;
  /** What is different in the database now. `null` when it could be anything. */
  changed: {
    /** The IDs of issues that are new, different, or no longer saved. */
    issues: string[];
    /** Lists with other issues, another state, or one of the changed issues. */
    lists: ListId[];
    /** Whether the projects, boards, releases, filters or fields to choose from are different. */
    projects: boolean;
  } | null;
}

/**
 * Boards, Jira filters and queries keep Jira's order. Recent starts with the last issue opened.
 * Other lists start with the last issue updated.
 */
export const readList = (account: string, list: ListId) =>
  invoke<IssueList>("read_list", { account, list });

/** The state of every list that Fettle knows, without its issues. */
export const listStates = (account: string) =>
  invoke<[ListId, ListState][]>("list_states", { account });

/** Tells the sync which lists the user is looking at, so that they come first. */
export const showLists = (account: string, lists: ListId[]) =>
  invoke<void>("show_lists", { account, lists });

/** What others have done, the latest first. */
export const readInbox = (account: string) => invoke<InboxItem[]>("read_inbox", { account });

/** Notes that the user has seen these events, or wants to see them again. */
export const markEvents = (account: string, ids: string[], isRead: boolean) =>
  invoke<void>("mark_events", { account, ids, isRead });

/** The notification that the user has clicked, only once. Without an issue, it was about several. */
export const takeClick = () => invoke<Click | null>("take_click");

export interface Click {
  account: string;
  issueId: string | null;
  /** The comment that it was about. */
  commentId?: string;
}

/** Calls `handle` when `takeClick` has something. Resolves to a function that stops it. */
export const onNotification = (handle: () => void) => listen("notification", handle);

/** All projects of the site with their boards and releases, by name. */
export const listProjects = (account: string) =>
  invoke<ProjectChoice[]>("list_projects", { account });

export const chooseProject = (account: string, id: string, isChosen: boolean) =>
  invoke<void>("choose_project", { account, id, isChosen });

/** Like everything that changes releases, this needs a connection. */
export const createRelease = (account: string, projectId: string, release: NewRelease) =>
  invoke<void>("create_release", { account, projectId, release });

export const changeRelease = (account: string, id: string, change: ReleaseChange) =>
  invoke<void>("change_release", { account, id, change });

/** Its issues get the other release instead, or none. */
export const deleteRelease = (account: string, id: string, moveTo?: string) =>
  invoke<void>("delete_release", { account, id, moveTo });

/** How many issues `moveOpenTo` would move. */
export const countUnresolved = (account: string, id: string) =>
  invoke<number>("count_unresolved", { account, id });

/** All fields of the site that lists can show, by name. */
export const listFields = (account: string) => invoke<ListField[]>("list_fields", { account });

/** Whether people can watch the issues of this site. */
export const hasWatching = (account: string) => invoke<boolean>("has_watching", { account });

/** Shows a field in lists and on boards, or removes it. */
export const chooseField = (account: string, id: string, isChosen: boolean) =>
  invoke<void>("choose_field", { account, id, isChosen });

/** The favourites from Jira and the chosen filters, by name. */
export const listFilters = (account: string) => invoke<FilterChoice[]>("list_filters", { account });

/** Fails when Jira cannot answer the query, and says why. Needs a connection. */
export const checkQuery = (account: string, jql: string) =>
  invoke<void>("check_query", { account, jql });

/** Searches the names of all filters in Jira that the user can see. Needs a connection. */
export const findFilters = (account: string, query: string) =>
  invoke<FilterChoice[]>("find_filters", { account, query });

export const chooseFilter = (account: string, { id, name }: FilterChoice, isChosen: boolean) =>
  invoke<void>("choose_filter", { account, id, name, isChosen });

/** The filters that are saved in Fettle, by name. */
export const listSavedFilters = (account: string) =>
  invoke<SavedFilter[]>("list_views", { account });

/** Without an ID, it is a new one. Returns its ID. */
export const saveFilter = (account: string, id: number | null, name: string, view: FilterView) =>
  invoke<number>("save_view", { account, id, name, view });

export const deleteFilter = (account: string, id: number) =>
  invoke<void>("delete_view", { account, id });

/** `null` when the user has never had one. */
export const readDashboards = (account: string) =>
  invoke<Dashboard[] | null>("read_dashboards", { account });

/** Replaces all of them. */
export const saveDashboards = (account: string, dashboards: Dashboard[]) =>
  invoke<void>("save_dashboards", { account, dashboards });

/**
 * A board of Jira, or a project as a board with one column per status. `null` when it is not known
 * any more.
 */
export const readBoard = (account: string, list: ListId) =>
  invoke<Board | null>("read_board", { account, list });

/** Searches all of Jira, or the texts of one project. Needs a connection. */
export const findInJira = (account: string, query: string, projectId?: string) =>
  invoke<Issue[]>("find_in_jira", { account, query, projectId });

/** Finds an issue by its key or a link to it, saves it and returns its ID. */
export const openIssue = (account: string, keyOrLink: string) =>
  invoke<string>("open_issue", { account, keyOrLink });

/** `null` when the issue is no longer saved. */
export const readIssue = (account: string, id: string) =>
  invoke<IssueDetails | null>("read_issue", { account, id });

/** The issue as in a list, without its details. */
export const readIssueRow = (account: string, id: string) =>
  invoke<Issue | null>("read_issue_row", { account, id });

/**
 * Several issues as lists show them, in no particular order. Those that are not saved any more are
 * missing. With a field, `others` has its value as well, unless only Jira knows it.
 */
export const readIssueRows = (account: string, ids: string[], fieldId?: string) =>
  invoke<Issue[]>("read_issue_rows", { account, ids, fieldId });

/** The same from Jira, which takes one request for up to 100 issues. */
export const findIssueRows = (account: string, ids: string[], fieldId: string) =>
  invoke<Issue[]>("find_issue_rows", { account, ids, fieldId });

/** Issues in which the user can change the same fields. */
export interface FormGroup {
  issueIds: string[];
  /** Empty when Jira lets the user change nothing. `null` until Fettle has loaded one of them. */
  fields: FormField[] | null;
}

export const formsOf = (account: string, ids: string[]) =>
  invoke<FormGroup[]>("forms_of", { account, ids });

/** Without the optional fields. Issues of the same project and type share what an ID asks for. */
export interface StatusWay extends Transition {
  id: string;
}

/** How the status of an issue can change. `null` until Fettle has loaded it. */
export interface StatusChanges {
  issueId: string;
  transitions: StatusWay[] | null;
}

/** Issues that are not saved any more are missing. */
export const transitionsOf = (account: string, ids: string[]) =>
  invoke<StatusChanges[]>("transitions_of", { account, ids });

/** Loads them from Jira, which takes one request for up to 100 issues. */
export const loadTransitions = (account: string, ids: string[]) =>
  invoke<void>("load_transitions", { account, ids });

/** Loads what is missing or outdated from Jira. `readIssue` has it afterwards. */
export const loadIssue = (account: string, id: string) =>
  invoke<void>("load_issue", { account, id });

/** Asks Jira once for every project and type which tabs its own page has for the fields. */
export const loadTabs = (account: string, id: string) => invoke<void>("load_tabs", { account, id });

/** All comments, oldest first. Needs a connection. */
export const allComments = (account: string, id: string) =>
  invoke<Comment[]>("all_comments", { account, id });

/** What was changed since someone has created the issue, oldest first. Needs a connection. */
export const issueHistory = (account: string, id: string) =>
  invoke<HistoryEntry[]>("issue_history", { account, id });

/** An image of the issue: an attachment, or a file in a text. */
export type ImageSource = { attachment: string; small?: "" } | { media: string; name: string };

const fileUrl = (query: Record<string, string>) =>
  `${convertFileSrc("", "fettle-file")}?${new URLSearchParams(query)}`;

/** The address of the picture of a person, for an `img`. It fails while there is none. */
export const pictureUrl = (account: string, personId: string) =>
  fileUrl({ account, person: personId });

/**
 * The address of an image for an `img`, or of an attached PDF file for an `iframe`. It fails when the
 * file is not there or when it is not certain which one is meant.
 */
export const imageUrl = (account: string, issueId: string, image: ImageSource) =>
  fileUrl({ account, issue: issueId, ...image });

export type Preview =
  | { kind: "pdf" }
  | { kind: "text"; text: string }
  | { kind: "tooLarge" }
  | { kind: "unknown" };

/** Finds out how the window can show a file that is not an image. Needs a connection at first. */
export const previewAttachment = (account: string, issueId: string, id: string) =>
  invoke<Preview>("preview_attachment", { account, issueId, id });

/**
 * Opens a file with its default app. Resolves to `false` when it could be a program, which is only
 * shown in the Finder.
 */
export const openAttachment = (account: string, issueId: string, id: string) =>
  invoke<boolean>("open_attachment", { account, issueId, id });

/** Saves a file in the Downloads folder. */
export const saveAttachment = (account: string, issueId: string, id: string) =>
  invoke<string>("save_attachment", { account, issueId, id });

/**
 * Deletes a file in Jira, where nobody can bring it back, and on this computer. Resolves to `false`
 * when another app has it open, so that its copy only goes later. Needs a connection.
 */
export const deleteAttachment = (account: string, issueId: string, id: string) =>
  invoke<boolean>("delete_attachment", { account, issueId, id });

/** Large files go to Rust in parts, so that they never have to fit into memory. */
const UPLOAD_PART = 4 * 1024 * 1024;

export type UploadOutcome = { result: "attached" } | { result: "unconfirmed"; reason: string };

/**
 * Attaches a file to an issue of this account. `onProgress` receives how much of it is sent, from 0
 * to 1. Rejects on a definite failure. Jira may already have an unconfirmed file.
 */
export async function uploadFile(
  account: string,
  issueId: string,
  file: File,
  name: string,
  onProgress: (share: number) => void,
) {
  const id = await invoke<number>("begin_upload", {
    account,
    issueId,
    name,
    mimeType: file.type,
  });
  try {
    for (let start = 0; start < file.size; start += UPLOAD_PART) {
      const part = await readPart(file.slice(start, start + UPLOAD_PART));
      await invoke("add_to_upload", part, { headers: { "fettle-upload": String(id) } });
    }
  } catch (error) {
    await invoke("cancel_upload", { id });
    throw error;
  }
  const progress = new Channel<number>((sent) => onProgress(sent / (file.size || 1)));
  return invoke<UploadOutcome>("finish_upload", { id, onProgress: progress });
}

/**
 * Finds an attachment by a name that no other one has. `null` when Jira does not have it. `mediaId` is
 * `null` when Jira does not tell how texts refer to it.
 */
export const findAttachedPicture = (account: string, issueId: string, name: string) =>
  invoke<{ id: string; mediaId: string | null } | null>("find_attached_picture", {
    account,
    issueId,
    name,
  });

const readPart = (part: Blob) =>
  part.arrayBuffer().catch(() => {
    throw "Fettle cannot read the file. It may have been moved or changed.";
  });

/** Loads the links to other websites. `readIssue` has them afterwards. Needs a connection. */
export const loadWebLinks = (account: string, id: string) =>
  invoke<void>("load_web_links", { account, id });

/**
 * Adds a link to a website. `mark` has to be the same when the user tries again, so that the link is
 * only there once. `isCorrected` says that it is not the same link as in the last try. Needs a
 * connection, like removing one.
 */
export const addWebLink = (
  account: string,
  issueId: string,
  link: Pick<WebLink, "url" | "title"> & { mark: string; isCorrected: boolean },
) => invoke<void>("add_web_link", { account, issueId, link });

/** Rejects when the link is not like this any more. */
export const removeWebLink = (account: string, issueId: string, link: WebLink) =>
  invoke<void>("remove_web_link", { account, issueId, link });

/** Every way to link two issues on this site. Needs a connection. */
export const linkTypes = (account: string) => invoke<LinkType[]>("link_types", { account });

/** `from` does to `to` what the type calls `outward`. Needs a connection. */
export const addLink = (account: string, typeId: string, from: string, to: string) =>
  invoke<void>("add_link", { account, typeId, from, to });

export const removeLink = (account: string, issueId: string, { id, issue }: Link) =>
  invoke<void>("remove_link", { account, issueId, otherId: issue.id, linkId: id });

/**
 * Notes that the user has opened the issue. It stays saved then, even when it leaves every list,
 * until 50 others have been opened.
 */
export const keepIssue = (account: string, id: string) =>
  invoke<void>("keep_issue", { account, id });

/** However many others the user opens, these stay on this Mac. */
export const saveIssuesInTabs = (account: string, ids: string[]) =>
  invoke<void>("save_issues_in_tabs", { account, ids });

export const searchIssues = (account: string, query: string) =>
  invoke<Issue[]>("search_issues", { account, query });

/** The user first, then everyone else who can be assigned. */
export const assignablePeople = (account: string, id: string) =>
  invoke<Person[]>("assignable_people", { account, id });

/** Asks Jira for people who can see the issue. Needs a connection. */
export const findPeople = (account: string, id: string, query: string) =>
  invoke<Person[]>("find_people", { account, id, query });

/** Every status that an issue can have, from open to done. */
export const listStatuses = (account: string) =>
  invoke<KnownStatus[]>("list_statuses", { account });

/** `null` when the user has never chosen one. */
export const readStatusOrder = (account: string) =>
  invoke<KnownStatus[] | null>("read_status_order", { account });

/** An empty one stands for the default. */
export const saveStatusOrder = (account: string, order: KnownStatus[]) =>
  invoke<void>("save_status_order", { account, order });

/**
 * What the user can choose for a field of the issue, as Fettle remembers it. `null` until it was
 * loaded once.
 */
export const fieldOptions = (account: string, id: string, fieldId: string) =>
  invoke<FieldOption[] | null>("field_options", { account, id, fieldId });

/** Asks Jira for them. The query only matters for fields with too many of them to load. */
export const findFieldOptions = (
  account: string,
  id: string,
  { id: fieldId, name, type }: Field,
  query: string,
) =>
  invoke<FieldOption[]>("find_field_options", {
    account,
    id,
    field: { id: fieldId, name, type },
    query,
  });

/** Every priority of the site, the highest first. */
export const listPriorities = (account: string) =>
  invoke<Priority[]>("list_priorities", { account });

/** Every label of the site. */
export const listLabels = (account: string) => invoke<string[]>("list_labels", { account });

/**
 * Saved issues that can be the parent of this one, the latest first and at most 100. Jira can still
 * refuse one, because every project has its own rules.
 */
export const possibleParents = (account: string, id: string, query: string) =>
  invoke<Issue[]>("possible_parents", { account, id, query });

/** The page of the issue in the browser. */
export const issueUrl = (account: string, id: string) =>
  invoke<string>("issue_url", { account, id });

export const openInJira = async (account: string, id: string) =>
  openUrl(await issueUrl(account, id));

export const listChanges = (account: string) => invoke<Changes>("list_changes", { account });

/**
 * Saves the edit at once. It reaches Jira in the background. `before` is what the field contained
 * when the user began to edit it, for fields that take a while.
 */
export const changeIssue = (account: string, id: string, edit: Edit, before?: Edit) =>
  invoke<void>("change_issue", { account, id, edit, before });

export interface IssueEdit {
  id: string;
  edit: Edit;
  before?: Edit;
}

/** Like `changeIssue` for several issues. Either all of them change or none. */
export const changeSeveralIssues = (account: string, edits: IssueEdit[]) =>
  invoke<void>("change_several_issues", { account, edits });

/** Keeps these issues, even if the user's own changes take them out of every list. */
export const saveSelectedIssues = (account: string, ids: string[]) =>
  invoke<void>("save_selected_issues", { account, ids });

/** The edit that flags an issue as an impediment, or takes the flag away. */
export const flagEdit = (account: string, id: string, isFlagged: boolean) =>
  invoke<Edit>("flag_edit", { account, id, isFlagged });

/** The fields of the issue with an unfinished text, whether or not the issue still has them. */
export const unfinishedFields = (account: string, id: string) =>
  invoke<DraftField[]>("unfinished_fields", { account, id });

export const readDraft = (account: string, id: string, field: DraftField) =>
  invoke<Draft | null>("read_draft", { account, id, field });

/** Keeps an unfinished text of this account, also after a restart. `null` removes it. */
export const saveDraft = (account: string, id: string, field: DraftField, draft: Draft | null) =>
  invoke<void>("save_draft", { account, id, field, draft });

/** Tries a rejected change again, on top of what Jira has now. */
export const retryChange = (account: string, id: number) =>
  invoke<void>("retry_change", { account, id });

/** Like `retryChange` for several changes. Either all of them wait again or none. */
export const retryChanges = (account: string, ids: number[]) =>
  invoke<void>("retry_changes", { account, ids });

/** Fails while another change to the same text waits, which editing this one would replace. */
export const expectEditable = (account: string, id: number) =>
  invoke<void>("expect_editable", { account, id });

/** Forgets a rejected change. */
export const discardChange = (account: string, id: number) =>
  invoke<void>("discard_change", { account, id });

/**
 * The new issue that the window has saved last, and whether one was sent without learning what
 * became of it.
 */
export const unfinishedIssue = (account: string) =>
  invoke<{ draft: unknown; attempt: unknown }>("unfinished_issue", { account });

/** Keeps an unfinished new issue of this account, also after a restart. `null` removes it. */
export const saveNewIssue = (account: string, draft: unknown) =>
  invoke<void>("save_new_issue", { account, draft });

/** The types of a project as Fettle remembers them. `null` until they were loaded once. */
export const createTypes = (account: string, projectId: string) =>
  invoke<CreateType[] | null>("create_types", { account, projectId });

/** Asks Jira for the types and remembers them. */
export const loadCreateTypes = (account: string, projectId: string) =>
  invoke<CreateType[]>("load_create_types", { account, projectId });

/** Like `createTypes`, for what a type asks for. */
export const createForm = (account: string, projectId: string, typeId: string) =>
  invoke<CreateForm | null>("create_form", { account, projectId, typeId });

export const loadCreateForm = (account: string, projectId: string, typeId: string) =>
  invoke<CreateForm>("load_create_form", { account, projectId, typeId });

/** Everyone who can work on the project, the user first. */
export const peopleInProject = (account: string, project: Project) =>
  invoke<Person[]>("people_in_project", { account, project });

/** Asks Jira for people who can see the issues of the project. */
export const findPeopleInProject = (account: string, project: Project, query: string) =>
  invoke<Person[]>("find_people_in_project", { account, project, query });

/** Like `fieldOptions`, for a new issue. */
export const optionsForNew = (
  account: string,
  projectId: string,
  typeId: string,
  fieldId: string,
) => invoke<FieldOption[] | null>("options_for_new", { account, projectId, typeId, fieldId });

/** Like `findFieldOptions`, for a new issue. */
export const findOptionsForNew = (
  account: string,
  projectId: string,
  typeId: string,
  { id, name, type }: Field,
  query: string,
) =>
  invoke<FieldOption[]>("find_options_for_new", {
    account,
    projectId,
    typeId,
    field: { id, name, type },
    query,
  });

/**
 * Saved issues of the project that a new one can belong to, at most 100. Those of the preferred
 * types come first.
 */
export const parentsInProject = (
  account: string,
  projectId: string,
  preferred: string[],
  query: string,
) => invoke<Issue[]>("parents_in_project", { account, projectId, preferred, query });

/**
 * Creates the issue in Jira. If this rejects, Jira does not have it. `isAgain` is for an issue that
 * Jira may have from the first time, so it is only sent if Jira still does not show it.
 */
export const createIssue = (account: string, issue: NewIssue, isAgain: boolean, draft?: unknown) =>
  invoke<Creation>("create_issue", { account, issue, isAgain, draft });

/** Looks for an issue after a lost response. `null` when Jira does not show it (yet). */
export const findCreatedIssue = (account: string) =>
  invoke<Creation | null>("find_created_issue", { account });

/** Allows sending another issue, because the last one is created or given up. */
export const forgetAttempt = (account: string) => invoke<void>("forget_attempt", { account });

export const openProjectInJira = async (account: string, id: string) =>
  openUrl(await invoke<string>("project_url", { account, id }));

export const readSession = () => invoke<Session>("read_session");

export interface SessionEvent {
  /** Whose data is saved now. */
  account: string | null;
}

/** Calls `handle` when the login or the account is different. Resolves to a function that stops it. */
export const onSession = (handle: (event: SessionEvent) => void) =>
  listen<SessionEvent>("session", ({ payload }) => handle(payload));

/**
 * Asks whether there is such a Jira site and returns its address. Rejects with a `LoginProblem`.
 */
export const checkSite = (site: string) => invoke<string>("check_site", { site });

/** Whether Fettle already uses this token. */
export const usesToken = (token: string) => invoke<boolean>("uses_token", { token });

/**
 * Asks Jira whether the login works and keeps it ready for `logIn`. Returns how many unsent changes
 * would stay behind with the current account. Rejects with a `LoginProblem`.
 */
export const checkLogin = (site: string, email: string, token: string, tokenExpires: string) =>
  invoke<number>("check_login", { site, email, token, tokenExpires });

/** Forgets the login that `checkLogin` keeps ready. */
export const forgetLogin = () => invoke<void>("forget_login");

/** Saves the login that was checked last and switches to its account. */
export const logIn = () => invoke<void>("log_in");

/** Removes the login and what was loaded with it. What the user has made stays. */
export const logOut = () => invoke<void>("log_out");

export const createToken = () =>
  openUrl("https://id.atlassian.com/manage-profile/security/api-tokens");

export const about = () => invoke<About>("about");

/**
 * Whether Fettle opens when the user logs in to the computer. "blocked" means that they have turned
 * it off in the settings of the system, and `null` that this Fettle is not installed.
 */
export type Autostart = "on" | "off" | "blocked" | null;

export const readAutostart = () => invoke<Autostart>("read_autostart");

/** Returns what it is afterwards. */
export const setAutostart = (isOn: boolean) => invoke<Autostart>("set_autostart", { isOn });

/** Asks GitHub for a newer version of Fettle. */
export const findUpdate = () => invoke<NewVersion | null>("find_update");

/** Loads a version that `findUpdate` has found. `onProgress` receives the percentage. */
export const downloadUpdate = (version: string, onProgress: (percentage: number) => void) =>
  invoke<void>("download_update", { version, onProgress: new Channel(onProgress) });

/** Replaces Fettle with the downloaded version and restarts it. Only comes back if that fails. */
export const installUpdate = (version: string) => invoke<void>("install_update", { version });

/** What the user can add to a report about a problem: the version, the system and the log. */
export const readDiagnostics = () => invoke<string>("read_diagnostics");

/** Opens an empty form in the browser. */
export const openReport = () =>
  openUrl("https://github.com/sprotte-dev/fettle/issues/new?template=problem.yml");

/** An error without its text, which could quote an issue. */
export interface WindowError {
  /** Where it has happened. "background" shows nothing. */
  part: "list" | "issue" | "window" | "background";
  /** The log only takes those that browsers use. */
  name: string;
  /** The number of an error that comes from React. */
  react: number | null;
  /** The file, line and column of the code. The log only takes files of Fettle. */
  places: [string, number, number][];
}

export const logWindowError = (error: WindowError) => invoke<void>("log_window_error", { error });

export const openDownloads = () => openUrl("https://github.com/sprotte-dev/fettle/releases/latest");

/** Calls `handle` for "Settings" in the menu of the app. Resolves to a function that stops it. */
export const onSettings = (handle: () => void) => listen("settings", handle);

/** Of the title bar. `null` follows the system. */
export const showTheme = (theme: Theme | null) => getCurrentWindow().setTheme(theme);

export const syncStatus = () => invoke<SyncStatus>("sync_status");

/** Calls `handle` after every sync. Resolves to a function that stops it. */
export const onSync = (handle: (event: SyncEvent) => void) =>
  listen<SyncEvent>("sync", ({ payload }) => handle(payload));
