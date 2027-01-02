// Everything the user can do. The keyboard, the right-click menu, tooltips and Cmd+K all read it
// from here, so a key is defined only once.
import { createContext, use, useLayoutEffect } from "react";
import {
  issueUrl,
  openInJira,
  type Dashboard,
  type Field as AnyField,
  type FieldType,
  type FieldValue,
  type FilterView,
  type FormField,
  type Issue,
  type ListField,
  type ListId,
  type SavedFilter,
  type Source,
} from "../backend";
import { NEW_QUERY } from "../lists/names";
import type { ReleaseTask } from "../releases/actions";
import { copy } from "./clipboard";
import type { Anchor } from "./Popover";
import { keyLabel, matchesKey } from "./keys";
import { useListFields } from "./listFields";
import { createListeners } from "./listeners";
import { listKey } from "./saved";
import { branchName } from "./text";

/** The fields of an issue that have a picker. Each is also the ID of the action that opens it. */
export type Field = "status" | "assignee" | "priority" | "labels" | "due" | "parent";

/** A field that Fettle only knows by its type, with what it contains. */
export type OtherField = FormField & { value?: FieldValue };

/** What the shell can change. For a field from a list, Jira's form says whether and how. */
export type Pickable = Field | OtherField | ListField | "any";

/** What can change in several issues at once. "any" asks for the field first. */
export type SeveralField = "status" | "assignee" | "priority" | "labels" | "any" | AnyField;

/** The fields without a key of their own that can change in several issues at once. */
export const isForSeveral = (type: FieldType) =>
  type === "versions" || type === "components" || type === "sprint";

/** The issues that the user has selected in a list. */
export interface Ticked {
  /** Empty when the list hides all of them. Then nothing can change. */
  issues: Issue[];
  has: (issue: Issue) => boolean;
  /**
   * Throws if a sync has hidden or removed one of these issues since a picker has opened. The list
   * says that it stays as it is.
   */
  expectActive: (ids: string[]) => void;
}

/** Whether Fettle knows what the field contains. Until then, it can be neither shown nor edited. */
export const isLoaded = (issue: Issue, field: Field) =>
  field === "status" || field === "assignee" || issue.isComplete;

/** What the window can always do. In a split view, every half has its own. */
export interface Shell {
  /** Whose issues the window shows. */
  account: string;
  showList: (list: ListId, inTab?: boolean) => void;
  /** Shows exactly what was saved, whatever the user has changed since then. */
  showFilter: (filter: SavedFilter, inTab?: boolean) => void;
  /** Shows what the query finds instead of the last one. A saved filter stays and can be updated. */
  runQuery: (jql: string) => void;
  /**
   * Without `takesFocus`, the arrow keys keep moving through the list. The page of the issue starts
   * at the comment, or else at the top, unless the issue is open already.
   */
  open: (issue: Issue, takesFocus: boolean, commentId?: string) => void;
  /** Lets the issue cover the list. Otherwise like `open`. */
  openFull: (issue: Issue, commentId?: string) => void;
  /** Gives the issue a tab of its own, without leaving the current one. */
  openInTab: (issue: Issue, commentId?: string) => void;
  /** Shows the issue next to what is here, instead of what the other half shows. */
  openBeside: (issue: Issue, commentId?: string) => void;
  /** Opens a tab with the page that Fettle starts with. */
  newTab: () => void;
  /** Shows the list next to the open issue again. */
  leaveFull: () => void;
  /** Whether there is only space for one thing at a time. */
  isNarrow: () => boolean;
  /** Whether an issue always covers the list. */
  alwaysCovers: () => boolean;
  /** Whether the keys belong to this half of the window. The other one must not take the focus. */
  isActive: () => boolean;
  closeIssue: () => void;
  /** The open issue is no longer saved, so there is no way back to it. */
  leaveGoneIssue: (id: string) => void;
  /**
   * Without an anchor, the picker opens next to the field, wherever the window shows it. "any" asks
   * for the field first.
   */
  pick: (field: Pickable, issue: Issue, anchor?: Anchor, isTicked?: boolean) => void;
  /** Like `pick`, for all selected issues. */
  pickForAll: (field: SeveralField, ticked: Ticked, anchor?: Anchor) => void;
  /** Lets the user watch the issue, or stop doing so. */
  watch: (issue: Issue, isWatching: boolean) => void;
  /** Flags the issue as an impediment, or takes the flag away. */
  flag: (issue: Issue, isFlagged: boolean) => void;
  showMenu: (issue: Issue, anchor: Anchor) => void;
  /** Opens the dialog for a new issue, or goes on with the unfinished one. */
  create: (parent?: Issue) => void;
  /** Shows for a moment that something is done, or why it has failed. */
  tell: (work: Promise<unknown>, done?: string) => void;
  /** Asks for a name. With the name of `current`, the view replaces what is saved there. */
  saveFilter: (view: FilterView, current?: SavedFilter) => void;
  renameFilter: (filter: SavedFilter) => void;
  deleteFilter: (filter: SavedFilter) => void;
  showDashboard: (id: string, inTab?: boolean) => void;
  createDashboard: () => void;
  renameDashboard: (dashboard: Dashboard) => void;
  deleteDashboard: (dashboard: Dashboard) => void;
  /** Decides what Fettle starts with. Without a dashboard, it is "My issues". */
  startWith: (dashboard: Dashboard | undefined) => void;
  showDashboardMenu: (dashboard: Dashboard, anchor: Anchor) => void;
  /** Asks for the dashboard. `hasUnsaved` says that the user sees something else than is added. */
  addToDashboard: (source: Source, hasUnsaved: boolean) => void;
  /** Opens the dialog for it. */
  manageRelease: (task: ReleaseTask) => void;
  /** Asks for the order of the statuses. */
  arrangeStatuses: (anchor?: Anchor) => void;
  /** Asks which fields to show in lists and on boards. */
  chooseFields: (anchor?: Anchor) => void;
  /** Asks which fields to show below the title of an issue. */
  chooseMainFields: (anchor?: Anchor) => void;
  toggleSearch: () => void;
  toggleProjects: () => void;
  toggleJiraFilters: () => void;
  toggleShortcuts: () => void;
  openSettings: () => void;
  toggleSidebar: () => void;
}

export type Move = "next" | "previous" | "first" | "last";

/** Between the columns of a board. */
export type Side = "left" | "right";
export type Vertical = "up" | "down";
export type Direction = Side | Vertical;

/** What the list or board on the screen offers. */
export interface View {
  selected?: Issue;
  /** What the user has selected to change it together. */
  ticked?: Ticked;
  /** Adds the issue with the focus to them, or takes it out. */
  tick?: () => void;
  tickAll?: () => void;
  /** Moves the focus and selects what it passes. */
  extend?: (to: Vertical) => void;
  move?: (to: Move) => void;
  /** The ID of the comment that the row of the issue quotes. */
  commentOf?: (issue: Issue) => string | undefined;
  moveAcross?: (to: Side) => void;
  /** Returns nothing when the issue has no card or there is no column on that side. */
  moveCard?: (issue: Issue, to: Side) => (() => void) | undefined;
  /** Returns nothing when the current list of the dashboard has no space on that side. */
  moveTile?: (to: Direction) => (() => void) | undefined;
  /** Opens what the user can do with the current list of the dashboard. */
  tileMenu?: () => void;
  /** Adds the list on the screen to a dashboard, or asks for lists on a dashboard. */
  addToDashboard?: () => void;
  /** The one on the screen. */
  dashboard?: Dashboard;
  /** Whether Fettle starts with it. */
  isStart?: boolean;
  /** Only on the page with the releases of a project. */
  createRelease?: () => void;
  /** Both only on the page of a release that can be changed. */
  addToRelease?: () => void;
  /** Asks for another release. Also only there. */
  moveIssues?: (issues: Issue[], anchor?: Anchor) => void;
  editRelease?: () => void;
  chooseSprint?: () => void;
  /** Asks which columns of the board to show. */
  chooseColumns?: () => void;
  /** Asks which groups of the list to collapse. Missing when it has none. */
  chooseGroups?: () => void;
  preview?: () => void;
  filter?: () => void;
  /** Goes to the query of the list. Only for a search with JQL. */
  editQuery?: () => void;
  /** Asks how to sort and group. */
  arrange?: () => void;
  /** Changes between rows and columns. */
  switchLayout?: () => void;
  /** The saved filter on the screen. */
  savedFilter?: SavedFilter;
  /** What the user filters by, unless exactly that is saved already. */
  unsaved?: FilterView;
  /** Only in the inbox. Returns nothing for an issue without news. */
  toggleRead?: (issue: Issue) => (() => void) | undefined;
  /** Missing when everything is read. */
  readAll?: () => void;
  /** Changes between all issues of the inbox and only the unread ones. */
  switchUnread?: () => void;
  /** Closes what lies on top of the view, one thing at a time. Missing when there is nothing. */
  leave?: () => void;
  focus?: () => void;
}

/** What the open issue offers. */
export interface Panel {
  issue?: Issue;
  focus: () => void;
  hasFocus: () => boolean;
  /** Runs what gives the page another width. The text on the screen stays where it is. */
  keepPlace: (change: () => void) => void;
  /** Whether the view behind it is out of reach. */
  coversView: boolean;
  /** Whether the user has chosen that. A small window leaves no choice. */
  isFull: boolean;
  /** Whether there is no view behind it, because the issue has a tab of its own. */
  isAlone: boolean;
  editSummary?: () => void;
  editDescription?: () => void;
  comment?: () => void;
  /** Asks which comment the user wants to reply to. */
  reply?: () => void;
  /** Both ask which of their own comments the user means. */
  editComment?: () => void;
  deleteComment?: () => void;
  /** Opens the editor for a field with a long text, by its ID. */
  editField?: (id: string) => void;
  /** Goes back to a text that is not sent yet. */
  continueText?: () => void;
  openParent?: (inTab?: boolean) => void;
  /** Asks for files. */
  attach?: () => void;
  /** Asks which attachment. Missing when the user can delete none. */
  deleteAttachment?: () => void;
  link?: () => void;
  /** Asks for a link to another website. */
  webLink?: () => void;
  /** Goes on to the next one of comments, history and both. */
  switchActivity?: () => void;
}

/** Where the user can go from here. Each is missing when there is nothing. */
export interface Ways {
  back?: () => void;
  forward?: () => void;
  nextTab?: () => void;
  previousTab?: () => void;
  closeTab?: () => void;
  /** Both only in a split view. */
  otherHalf?: () => void;
  separate?: () => void;
}

interface Parts {
  ways?: Ways;
  view?: View;
  panel?: Panel;
  /** Covers the view until it is closed. */
  overlay?: { close: () => void };
}

export interface Context extends Parts {
  shell: Shell;
  /** The issue the action is about: the one that was clicked, the open one or the selected one. */
  issue?: Issue;
  /** The one that a change is for, if it is only one. A selected issue comes before the others. */
  target?: Issue;
  /** Whether `target` is the only selected issue. */
  isTicked: boolean;
  /** Set when a change is for all of them. There are at least two. */
  several?: Ticked;
  /** Whether everything that a change would be for is hidden. Then `target` is missing. */
  isHidden: boolean;
  /** Whether the user has chosen it with the mouse. */
  isClicked: boolean;
  /** What was clicked. */
  anchor?: Anchor;
}

export interface Action {
  name: string;
  /** Only for those that can have the same name as another one. */
  id?: string;
  /** The first one is shown to the user. */
  keys?: string[];
  /** Part of the right-click menu of an issue. */
  isInMenu?: boolean;
  /** Only useful with its key, so Cmd+K leaves it out. */
  isKeyOnly?: boolean;
  /**
   * With several issues selected: whether it changes all of them, or only works for one at a time.
   * Left out when it changes no issue. See `forOne`.
   */
  scope?: "one" | "all";
  /**
   * Returns what to do, in a new tab if it opens a list and is asked to, or nothing while the
   * action is not allowed. Left out when the part of the
   * window that has the focus handles the key itself, see `isActionKey`.
   */
  prepare?: (context: Context) => ((inTab?: boolean) => void) | undefined;
}

/** Also for the projects, boards and filters of the user, which are not known in advance. */
export const goTo = (name: string, list: ListId, keys?: string[]): Action => ({
  name: `Go to ${name}`,
  id: listKey(list),
  keys,
  prepare:
    ({ shell }) =>
    (inTab) =>
      shell.showList(list, inTab),
});

export const goToFilter = (filter: SavedFilter): Action => ({
  name: `Go to ${filter.name}`,
  id: `saved:${filter.id}`,
  prepare:
    ({ shell }) =>
    (inTab) =>
      shell.showFilter(filter, inTab),
});

export const goToDashboard = ({ id, name }: Dashboard): Action => ({
  name: `Go to ${name}`,
  id: `dashboard:${id}`,
  prepare:
    ({ shell }) =>
    (inTab) =>
      shell.showDashboard(id, inTab),
});

const move = (name: string, to: Move, keys: string[]): Action => ({
  name,
  keys,
  isKeyOnly: true,
  prepare: ({ view }) => view?.move && (() => view.move?.(to)),
});

const moveAcross = (name: string, to: Side, key: string): Action => ({
  name,
  keys: [key],
  isKeyOnly: true,
  prepare: ({ view, panel }) =>
    panel?.coversView ? undefined : view?.moveAcross && (() => view.moveAcross?.(to)),
});

const moveCard = (name: string, to: Side, key: string): Action => ({
  name,
  keys: [key],
  prepare: ({ view, panel, issue }) => {
    if (panel?.coversView) return;
    return view?.moveTile ? view.moveTile(to) : issue && view?.moveCard?.(issue, to);
  },
});

/** A dashboard has no selection, and a list has nothing to move. */
const extendOrMoveTile = (name: string, to: Vertical, key: string): Action => ({
  name,
  keys: [key],
  prepare: ({ view, panel }) => {
    if (panel?.coversView) return;
    return view?.moveTile ? view.moveTile(to) : view?.extend && (() => view.extend?.(to));
  },
});

/** With several issues selected, it must not pick one of them. */
const forOne = (action: Action): Action => ({
  ...action,
  scope: "one",
  prepare: (context) => (context.several ? undefined : action.prepare?.(context)),
});

const pick = (name: string, field: Field, key: string): Action => ({
  name,
  keys: [key],
  isInMenu: true,
  prepare({ shell, target, anchor, isTicked }) {
    if (!target || !isLoaded(target, field)) return;
    return () => shell.pick(field, target, anchor, isTicked);
  },
});

const pickForAll = (name: string, field: Field & SeveralField, key: string): Action => {
  const action = pick(name, field, key);
  return {
    ...action,
    scope: "all",
    prepare(context) {
      const { shell, several, anchor } = context;
      if (!several) return action.prepare?.(context);
      return () => shell.pickForAll(field, several, anchor);
    },
  };
};

/** Only for the open issue. */
const onPage = (
  name: string,
  act: Exclude<
    keyof Panel,
    "issue" | "focus" | "hasFocus" | "keepPlace" | "coversView" | "isFull" | "isAlone" | "editField"
  >,
  key?: string,
): Action => ({
  name,
  keys: key === undefined ? undefined : [key],
  prepare: ({ panel }) => panel?.[act],
});

/** Only for a saved filter. */
const onFilter = (name: string, act: "renameFilter" | "deleteFilter"): Action => ({
  name,
  prepare: ({ shell, view }) => {
    const filter = view?.savedFilter;
    return filter && (() => shell[act](filter));
  },
});

/** Only for the dashboard on the screen. */
const onDashboard = (name: string, act: "renameDashboard" | "deleteDashboard"): Action => ({
  name,
  prepare: ({ shell, view }) => {
    const dashboard = view?.dashboard;
    return dashboard && (() => shell[act](dashboard));
  },
});

/** Takes the issue somewhere else. */
const share = (name: string, key: string, run: (issue: Issue, shell: Shell) => void): Action => ({
  name,
  keys: [key],
  isInMenu: true,
  prepare: ({ shell, issue }) => issue && (() => run(issue, shell)),
});

/** Where the page of the issue starts. An open one stays where the user has scrolled to. */
const startOf = (issue: Issue, { view, panel }: Context) =>
  panel?.issue?.id === issue.id ? undefined : view?.commentOf?.(issue);

const ALL = {
  open: {
    name: "Open",
    keys: ["Enter"],
    isInMenu: true,
    prepare: (context) => {
      const { shell, issue, isClicked, panel } = context;
      if (!issue) return;
      // The second Enter goes further than the first one.
      const isSecond = !isClicked && panel?.issue?.id === issue.id && panel.hasFocus();
      if (isSecond) return panel.coversView ? undefined : () => shell.openFull(issue);
      return () => shell.open(issue, true, startOf(issue, context));
    },
  },
  fullView: {
    name: "Full view",
    keys: ["z"],
    isInMenu: true,
    prepare: (context) => {
      const { shell, issue, panel } = context;
      if (panel?.isFull) return shell.leaveFull;
      if (!issue || panel?.isAlone || shell.alwaysCovers()) return;
      return () => shell.openFull(issue, startOf(issue, context));
    },
  },
  openInTab: {
    name: "Open in new tab",
    keys: ["mod+Enter"],
    isInMenu: true,
    prepare: (context) => {
      const { shell, issue, panel } = context;
      if (!issue || (panel?.isAlone && panel.issue?.id === issue.id)) return;
      return () => shell.openInTab(issue, startOf(issue, context));
    },
  },
  openBeside: {
    name: "Open side by side",
    keys: ["shift+Enter"],
    isInMenu: true,
    prepare: (context) => {
      const { shell, issue, panel } = context;
      const isHere = panel?.isAlone && panel.issue?.id === issue?.id;
      if (!issue || isHere || shell.isNarrow()) return;
      return () => shell.openBeside(issue, startOf(issue, context));
    },
  },
  status: pickForAll("Change status", "status", "s"),
  assignee: pickForAll("Assign", "assignee", "a"),
  priority: pickForAll("Change priority", "priority", "p"),
  labels: pickForAll("Change labels", "labels", "l"),
  due: forOne(pick("Change due date", "due", "d")),
  parent: forOne(pick("Change parent", "parent", "shift+p")),
  otherField: {
    name: "Change another field",
    keys: ["shift+f"],
    isInMenu: true,
    scope: "all",
    prepare({ shell, target, several, anchor, isTicked }) {
      if (several) return () => shell.pickForAll("any", several, anchor);
      return target && (() => shell.pick("any", target, undefined, isTicked));
    },
  },
  moveIssues: {
    name: "Move to another release",
    keys: ["shift+v"],
    isInMenu: true,
    scope: "all",
    prepare({ view, panel, target, several, anchor }) {
      const issues = several?.issues ?? (target && [target]);
      if (panel?.coversView || !view?.moveIssues || !issues) return;
      return () => view.moveIssues?.(issues, anchor);
    },
  },
  watch: forOne({
    name: "Watch or stop watching",
    keys: ["shift+s"],
    isInMenu: true,
    prepare({ shell, target }) {
      const watching = target?.watching;
      return watching ? () => shell.watch(target, !watching.isWatching) : undefined;
    },
  }),
  flag: forOne({
    name: "Flag or remove flag",
    keys: ["x"],
    isInMenu: true,
    prepare({ shell, target }) {
      if (!target || target.impediment === null) return;
      return () => shell.flag(target, !target.impediment);
    },
  }),
  createSubtask: forOne({
    name: "Create subtask",
    keys: ["shift+n"],
    isInMenu: true,
    prepare({ shell, target }) {
      if (!target?.project || !target.kind || target.kind.isSubtask) return;
      return () => shell.create(target);
    },
  }),
  openParent: onPage("Open parent", "openParent", "u"),
  summary: onPage("Edit summary", "editSummary", "e"),
  description: onPage("Edit description", "editDescription", "shift+e"),
  comment: onPage("Comment", "comment", "c"),
  reply: onPage("Reply to a comment", "reply", "shift+c"),
  editComment: onPage("Edit a comment", "editComment", "shift+m"),
  deleteComment: onPage("Delete a comment", "deleteComment"),
  attach: onPage("Attach files", "attach", "shift+a"),
  deleteAttachment: onPage("Delete an attachment", "deleteAttachment"),
  link: onPage("Link an issue", "link", "shift+l"),
  webLink: onPage("Add a web link", "webLink"),
  switchActivity: onPage("Switch between comments and history", "switchActivity", "shift+h"),
  continueText: onPage("Continue unsent text", "continueText"),
  send: { name: "Save or send the text", keys: ["mod+Enter"] },
  copyKey: share("Copy key", "y", ({ key }, { tell }) => tell(copy(key), `Copied ${key}`)),
  copyLink: share("Copy link", "shift+y", ({ id, key }, { account, tell }) =>
    tell(copy(issueUrl(account, id)), `Copied the link to ${key}`),
  ),
  copyBranch: share("Copy branch name", "shift+b", (issue, { tell }) => {
    const name = branchName(issue);
    tell(copy(name), `Copied ${name}`);
  }),
  openInJira: share("Open in Jira", "o", ({ id }, { account, tell }) =>
    tell(openInJira(account, id)),
  ),
  read: {
    name: "Mark as read or unread",
    keys: ["r"],
    isInMenu: true,
    prepare: ({ view, issue }) => issue && view?.toggleRead?.(issue),
  },
  readAll: {
    name: "Mark all as read",
    keys: ["shift+r"],
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.readAll),
  },
  switchUnread: {
    name: "Switch between all and unread",
    keys: ["shift+u"],
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.switchUnread),
  },
  next: move("Next issue", "next", ["j", "ArrowDown"]),
  previous: move("Previous issue", "previous", ["k", "ArrowUp"]),
  tick: {
    name: "Select or deselect",
    keys: ["t"],
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.tick),
  },
  tickAll: {
    name: "Select all issues",
    keys: ["mod+a"],
    // The text of the open issue can be selected as well.
    prepare: ({ view, panel }) =>
      panel?.coversView || panel?.hasFocus() ? undefined : view?.tickAll,
  },
  first: move("First issue", "first", ["Home"]),
  last: move("Last issue", "last", ["End"]),
  columnLeft: moveAcross("Previous column", "left", "ArrowLeft"),
  columnRight: moveAcross("Next column", "right", "ArrowRight"),
  cardLeft: moveCard("Move card or list left", "left", "shift+ArrowLeft"),
  cardRight: moveCard("Move card or list right", "right", "shift+ArrowRight"),
  tileUp: extendOrMoveTile("Extend selection or move list up", "up", "shift+ArrowUp"),
  tileDown: extendOrMoveTile("Extend selection or move list down", "down", "shift+ArrowDown"),
  tileMenu: {
    name: "Options of the list",
    keys: ["m"],
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.tileMenu),
  },
  createRelease: {
    name: "New release",
    prepare: ({ view }) => view?.createRelease,
  },
  addToRelease: {
    name: "Add issues to the release",
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.addToRelease),
  },
  editRelease: {
    name: "Edit release",
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.editRelease),
  },
  chooseSprint: {
    name: "Choose sprint",
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.chooseSprint),
  },
  chooseColumns: {
    name: "Show or hide columns",
    keys: ["h"],
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.chooseColumns),
  },
  chooseGroups: {
    name: "Collapse or expand groups",
    keys: ["g"],
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.chooseGroups),
  },
  preview: {
    name: "Preview",
    keys: [" "],
    prepare: ({ view, panel }) => (panel ? undefined : view?.preview),
  },
  filter: {
    name: "Filter",
    keys: ["f"],
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.filter),
  },
  query: {
    name: "Search with JQL",
    keys: ["q"],
    prepare: ({ shell, view, panel }) => {
      const edit = panel?.coversView ? undefined : view?.editQuery;
      return (inTab) => (edit && !inTab ? edit() : shell.showList(NEW_QUERY, inTab));
    },
  },
  arrange: {
    name: "Sort and group",
    keys: ["v"],
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.arrange),
  },
  arrangeStatuses: {
    name: "Arrange statuses",
    prepare:
      ({ shell }) =>
      () =>
        shell.arrangeStatuses(),
  },
  fields: {
    name: "Choose fields for lists",
    prepare:
      ({ shell }) =>
      () =>
        shell.chooseFields(),
  },
  mainFields: {
    name: "Choose main fields of issues",
    prepare:
      ({ shell }) =>
      () =>
        shell.chooseMainFields(),
  },
  switchLayout: {
    name: "Switch between list and board",
    keys: ["b"],
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.switchLayout),
  },
  saveFilter: {
    name: "Save filter",
    keys: ["mod+s"],
    prepare: ({ shell, view, panel }) => {
      const unsaved = panel?.coversView ? undefined : view?.unsaved;
      return unsaved && (() => shell.saveFilter(unsaved, view?.savedFilter));
    },
  },
  renameFilter: onFilter("Rename filter", "renameFilter"),
  deleteFilter: onFilter("Delete filter", "deleteFilter"),
  addToDashboard: {
    name: "Add to dashboard",
    keys: ["shift+d"],
    prepare: ({ view, panel }) => (panel?.coversView ? undefined : view?.addToDashboard),
  },
  createDashboard: {
    name: "New dashboard",
    prepare: ({ shell }) => shell.createDashboard,
  },
  renameDashboard: onDashboard("Rename dashboard", "renameDashboard"),
  deleteDashboard: onDashboard("Delete dashboard", "deleteDashboard"),
  startHere: {
    name: "Start with this dashboard",
    prepare: ({ shell, view }) => {
      const { dashboard, isStart } = view ?? {};
      return dashboard && !isStart ? () => shell.startWith(dashboard) : undefined;
    },
  },
  startWithMine: {
    name: "Start with My issues again",
    prepare: ({ shell, view }) => (view?.isStart ? () => shell.startWith(undefined) : undefined),
  },
  close: {
    name: "Close",
    keys: ["Escape"],
    isKeyOnly: true,
    prepare: ({ shell, view, panel, overlay }) => {
      if (overlay) return overlay.close;
      if (!panel) return view?.leave;
      if (panel.isAlone) return;
      return panel.isFull ? shell.leaveFull : shell.closeIssue;
    },
  },
  search: {
    name: "Search",
    keys: ["mod+k"],
    isKeyOnly: true,
    prepare: ({ shell }) => shell.toggleSearch,
  },
  inbox: goTo("Inbox", { kind: "inbox" }, ["i"]),
  mine: goTo("My issues", { kind: "mine" }, ["mod+1"]),
  sprint: goTo("Current sprint", { kind: "sprint" }, ["mod+2"]),
  recent: goTo("Recently opened", { kind: "recent" }, ["mod+3"]),
  back: {
    name: "Go back",
    // Brackets need another key on many keyboards.
    keys: ["mod+ArrowLeft", "mod+["],
    prepare: ({ ways }) => ways?.back,
  },
  forward: {
    name: "Go forward",
    keys: ["mod+ArrowRight", "mod+]"],
    prepare: ({ ways }) => ways?.forward,
  },
  newTab: {
    name: "New tab",
    keys: ["mod+t"],
    prepare: ({ shell }) => shell.newTab,
  },
  closeTab: {
    name: "Close tab",
    keys: ["mod+w"],
    prepare: ({ ways }) => ways?.closeTab,
  },
  nextTab: {
    name: "Next tab",
    keys: ["ctrl+Tab"],
    prepare: ({ ways }) => ways?.nextTab,
  },
  previousTab: {
    name: "Previous tab",
    keys: ["ctrl+shift+Tab"],
    prepare: ({ ways }) => ways?.previousTab,
  },
  otherHalf: {
    name: "Go to the other half",
    keys: ["w"],
    prepare: ({ ways }) => ways?.otherHalf,
  },
  separate: {
    name: "Turn the split view into two tabs",
    keys: ["shift+w"],
    prepare: ({ ways }) => ways?.separate,
  },
  create: {
    name: "Create issue",
    keys: ["n"],
    prepare:
      ({ shell }) =>
      () =>
        shell.create(),
  },
  projects: {
    name: "Choose projects",
    keys: ["mod+p"],
    prepare: ({ shell }) => shell.toggleProjects,
  },
  jiraFilters: {
    name: "Choose Jira filters",
    keys: ["shift+mod+p"],
    prepare: ({ shell }) => shell.toggleJiraFilters,
  },
  settings: {
    name: "Settings",
    keys: ["mod+,"],
    prepare: ({ shell }) => shell.openSettings,
  },
  sidebar: {
    name: "Show or hide the sidebar",
    keys: ["mod+b"],
    prepare: ({ shell }) => shell.toggleSidebar,
  },
  shortcuts: {
    name: "Keyboard shortcuts",
    keys: ["?"],
    prepare: ({ shell }) => shell.toggleShortcuts,
  },
} satisfies Record<string, Action>;

export type ActionId = keyof typeof ALL;

export const ACTIONS: Record<ActionId, Action> = ALL;

export const ACTION_IDS = Object.keys(ACTIONS) as ActionId[];

/** The key to show next to an action. */
export const actionKey = ({ keys }: Action) => keys && keyLabel(keys[0]);

export const isActionKey = (event: Parameters<typeof matchesKey>[0], id: ActionId) =>
  ACTIONS[id].keys?.some((key) => matchesKey(event, key)) ?? false;

/** Changes what the user has clicked in a row or card, by its `data-field`. */
export function usePickField() {
  const actions = useActions();
  const chosen = useListFields();
  return (id: string, issue: Issue, anchor: Element) => {
    const context = actions.context(issue, anchor, true);
    // The parent can be a chosen field too, but only its action can change it.
    if (id in ACTIONS) return actions.prepare(id as ActionId, context)?.();
    const field = chosen.find((field) => field.id === id);
    if (!field) return;
    const { shell, several, isTicked } = context;
    if (!several) shell.pick(field, issue, anchor, isTicked);
    else if (isForSeveral(field.type)) shell.pickForAll(field, several, anchor);
    else shell.tell(Promise.reject(onlyForOne(`Change ${field.name}`)));
  };
}

const onlyForOne = (name: string) =>
  `"${name}" works for one issue at a time. Clear the selection with ${keyLabel("Escape")} first.`;

const ALL_HIDDEN = `All selected issues are hidden here. Clear the selection with ${keyLabel("Escape")} first.`;

/** Runs actions on whatever is on the screen. */
export class Actions {
  readonly parts: Parts = {};
  private readonly listeners = createListeners();
  private snapshot?: Context;
  readonly subscribe = this.listeners.subscribe;
  readonly current = () => (this.snapshot ??= this.context());

  constructor(readonly shell: Shell) {}

  provide<P extends keyof Parts>(part: P, value: Parts[P]) {
    this.parts[part] = value;
    this.snapshot = undefined;
    this.listeners.notify();
  }

  /**
   * Without an issue, it is about what the keys reach. An issue that was clicked `inList` stands for
   * all selected ones if it is one of them.
   */
  context(issue?: Issue, anchor?: Anchor, inList = false): Context {
    const { view, panel } = this.parts;
    const ticked = panel?.coversView ? undefined : view?.ticked;
    const isForTicked = ticked && (issue ? inList && ticked.has(issue) : true);
    const chosen = issue ?? (panel ? panel.issue : view?.selected);
    return {
      shell: this.shell,
      ...this.parts,
      issue: chosen,
      target: isForTicked ? ticked.issues[0] : chosen,
      isTicked: isForTicked === true && ticked.issues.length === 1,
      several: isForTicked && ticked.issues.length > 1 ? ticked : undefined,
      isHidden: isForTicked === true && ticked.issues.length === 0,
      isClicked: issue !== undefined,
      anchor,
    };
  }

  /** Returns what to do, which can also be to say why nothing happens. */
  prepare(id: ActionId, context = this.context()) {
    const { name, scope, prepare } = ACTIONS[id];
    const reason =
      (scope && context.isHidden && ALL_HIDDEN) ||
      (scope === "one" && context.several && onlyForOne(name));
    return reason ? () => context.shell.tell(Promise.reject(reason)) : prepare?.(context);
  }

  run(id: ActionId, issue?: Issue, anchor?: Anchor) {
    this.prepare(id, this.context(issue, anchor))?.();
  }
}

export const ActionsContext = createContext<Actions | null>(null);

export const useActions = () => use(ActionsContext)!;

/** Tells the actions what a part of the window can do while it is on the screen. */
export function useProvide<P extends keyof Parts>(part: P, value: Parts[P]) {
  const actions = useActions();
  useLayoutEffect(() => {
    actions.provide(part, value);
    return () => actions.provide(part, undefined);
  }, [actions, part, value]);
}
