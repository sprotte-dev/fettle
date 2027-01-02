// Everything here is made up: a tea company with an online shop, a smart kettle and a tea room.
import type {
  Attachment,
  Board,
  Comment,
  Content,
  Dashboard,
  FieldOption,
  FieldType,
  FilledField,
  Form,
  HistoryEntry,
  Issue,
  IssueDetails,
  Kind,
  LinkType,
  ListField,
  NewsEvent,
  Person,
  Priority,
  Project,
  Release,
  Status,
  Transition,
} from "../../src/backend";
import type { AdfNode } from "../../src/shared/RichText";

export const ME: Person = { id: "robin", name: "Robin Steep" };
const SAM: Person = { id: "sam", name: "Sam Potter" };
const KIM: Person = { id: "kim", name: "Kim Kettle" };
const ALEX: Person = { id: "alex", name: "Alex Mug" };
const IDA: Person = { id: "ida", name: "Ida Leaf" };
export const PEOPLE: [Person, ...Person[]] = [ME, ALEX, IDA, KIM, SAM];

export const STATUSES: Record<string, Status> = {
  todo: { id: "1", name: "To do", category: "toDo" },
  progress: { id: "2", name: "In progress", category: "inProgress" },
  review: { id: "3", name: "In review", category: "inProgress" },
  done: { id: "4", name: "Done", category: "done" },
};

export const PRIORITIES: Priority[] = ["Highest", "High", "Medium", "Low", "Lowest"].map(
  (name, index) => ({ id: String(index + 1), name }),
);

const kind = (name: string): Kind => ({ id: name, name, isSubtask: name === "Subtask" });
export const KINDS = ["Epic", "Story", "Task", "Bug", "Subtask"].map(kind);

const SHOP: Project = { id: "1", key: "SHOP", name: "Online shop" };
const KTL: Project = { id: "2", key: "KTL", name: "Smart kettle" };
const ROOM: Project = { id: "3", key: "ROOM", name: "Tea room" };
export const PROJECTS = [SHOP, KTL, ROOM];

const listField = (id: string, name: string, type: FieldType): ListField => ({
  id,
  name,
  type,
  projectId: null,
  isChosen: false,
});
export const LIST_FIELDS = [
  listField("duedate", "Due date", "date"),
  listField("parent", "Parent", "choice"),
  listField("reporter", "Reporter", "person"),
];

const HOUR = 3_600_000;
const now = Date.now();
export const hoursAgo = (hours: number) => new Date(now - hours * HOUR).toISOString();
const inDays = (days: number) => new Date(now + days * 24 * HOUR).toISOString().slice(0, 10);

interface More {
  due?: number;
  labels?: string[];
  parent?: string;
  isFlagged?: boolean;
}
type Row = [
  key: string,
  summary: string,
  status: keyof typeof STATUSES,
  /** 1 is the highest. */
  priority: number,
  kind: string,
  assignee: Person | null,
  hours: number,
  more?: More,
];

const ROWS: Row[] = [
  [
    "SHOP-142",
    "Checkout forgets the gift note after a failed payment",
    "progress",
    1,
    "Bug",
    ME,
    0.4,
    { due: 1, labels: ["checkout"], parent: "SHOP-96" },
  ],
  [
    "KTL-58",
    "Kettle does not whistle when the lid is open",
    "progress",
    2,
    "Bug",
    ME,
    1.2,
    { labels: ["firmware"] },
  ],
  [
    "SHOP-151",
    "Show brewing time and temperature on every tea",
    "review",
    2,
    "Story",
    ME,
    2.1,
    { due: 3, labels: ["product-page"] },
  ],
  [
    "SHOP-147",
    "Sort the tea list by caffeine",
    "review",
    3,
    "Story",
    ME,
    5,
    { labels: ["product-page"] },
  ],
  [
    "KTL-61",
    "Keep warm switches off after 29 minutes instead of 30",
    "todo",
    2,
    "Bug",
    ME,
    3,
    { due: 2, labels: ["firmware"], isFlagged: true },
  ],
  [
    "SHOP-139",
    "Send the refill reminder only once",
    "todo",
    2,
    "Bug",
    ME,
    6.5,
    { labels: ["email"], isFlagged: true },
  ],
  ["ROOM-24", "Print the winter menu", "todo", 3, "Task", ME, 9, { due: 6 }],
  [
    "SHOP-133",
    "Write down how a tea sampler is priced",
    "todo",
    3,
    "Task",
    ME,
    22,
    { labels: ["docs"] },
  ],
  [
    "KTL-49",
    "Ask for the altitude before the first boil",
    "todo",
    4,
    "Story",
    ME,
    30,
    { labels: ["onboarding"] },
  ],
  [
    "SHOP-128",
    "Remember the last grind size for matcha",
    "todo",
    5,
    "Story",
    ME,
    49,
    { labels: ["product-page"] },
  ],
  [
    "SHOP-150",
    "Gift wrap is missing from the order email",
    "done",
    2,
    "Bug",
    ME,
    7,
    { labels: ["email"] },
  ],
  [
    "KTL-55",
    "Boil to 80 degrees for green tea",
    "done",
    2,
    "Story",
    ME,
    26,
    { labels: ["firmware"] },
  ],
  ["SHOP-137", "Compress the photos of the tea tins", "done", 3, "Task", ME, 51],
  ["ROOM-19", "Descale the big kettle", "done", 3, "Task", ME, 74],

  [
    "SHOP-96",
    "A checkout that forgives mistakes",
    "progress",
    2,
    "Epic",
    SAM,
    12,
    { labels: ["checkout"] },
  ],
  [
    "SHOP-153",
    "Pay with a voucher and a card together",
    "progress",
    2,
    "Story",
    SAM,
    1.6,
    { labels: ["checkout"], parent: "SHOP-96" },
  ],
  [
    "SHOP-154",
    "Out of stock teas still look available in search",
    "progress",
    1,
    "Bug",
    IDA,
    0.8,
    { due: 1 },
  ],
  [
    "SHOP-149",
    "Address form rejects house numbers with letters",
    "review",
    2,
    "Bug",
    ALEX,
    3.4,
    { labels: ["checkout"], parent: "SHOP-96", isFlagged: true },
  ],
  ["SHOP-155", "Let people reorder their last basket", "todo", 3, "Story", null, 4.4],
  [
    "SHOP-156",
    "Loose leaf prices round to the wrong cent",
    "todo",
    2,
    "Bug",
    null,
    2.7,
    { labels: ["checkout"] },
  ],
  ["SHOP-152", "Add the Darjeeling first flush", "todo", 3, "Task", IDA, 8, { due: 9 }],
  [
    "SHOP-144",
    "Show delivery days before the checkout",
    "done",
    2,
    "Story",
    SAM,
    20,
    { labels: ["checkout"], parent: "SHOP-96" },
  ],
  ["SHOP-146", "Oolong opens the page of a teapot", "done", 1, "Bug", ALEX, 31],
  [
    "SHOP-157",
    "Reproduce the failed payment with a test card",
    "done",
    3,
    "Subtask",
    ME,
    1.1,
    { parent: "SHOP-142" },
  ],
  [
    "SHOP-158",
    "Keep the note when the basket is restored",
    "progress",
    3,
    "Subtask",
    ME,
    0.6,
    { parent: "SHOP-142" },
  ],

  [
    "KTL-62",
    "App says boiling while the kettle is empty",
    "progress",
    1,
    "Bug",
    KIM,
    1.9,
    { labels: ["firmware"] },
  ],
  ["KTL-60", "Make the light patina green while it keeps warm", "review", 4, "Story", KIM, 11],
  [
    "KTL-57",
    "Update the firmware without unplugging",
    "progress",
    2,
    "Story",
    ALEX,
    15,
    { labels: ["firmware"] },
  ],
  ["KTL-63", "Alarm rings twice when the clock changes", "todo", 3, "Bug", null, 6],
  ["KTL-64", "Child lock for the boil button", "todo", 2, "Story", KIM, 13, { due: 12 }],
  ["KTL-52", "Pair two phones with one kettle", "todo", 4, "Story", null, 60],
  ["KTL-54", "Whistle louder than the dishwasher", "done", 4, "Task", KIM, 44],

  ["ROOM-27", "Table four wobbles again", "progress", 3, "Task", SAM, 2.4],
  ["ROOM-26", "Biscuits are too close to the sink", "todo", 5, "Task", IDA, 16],
  ["ROOM-25", "Order more Earl Grey", "progress", 1, "Task", IDA, 0.9, { due: 0 }],
  ["ROOM-22", "Label the tea tins", "done", 3, "Task", KIM, 36],
  ["ROOM-28", "Plan the tasting on Saturday", "todo", 2, "Task", SAM, 5.5, { due: 4 }],
];

const idOf = (key: string) => String(ROWS.findIndex(([other]) => other === key) + 1);

export const ISSUES: Issue[] = ROWS.map(
  ([key, summary, status, priority, type, assignee, hours, more = {}], index) => {
    const parent = ROWS.find(([other]) => other === more.parent);
    return {
      id: String(index + 1),
      key,
      summary,
      status: STATUSES[status],
      priority: PRIORITIES[priority - 1],
      assignee,
      updated: hoursAgo(hours),
      isMine: assignee === ME,
      isFlagged: more.isFlagged ?? false,
      impediment: more.isFlagged ?? false,
      kind: kind(type),
      labels: more.labels ?? [],
      parent: parent ? { id: idOf(parent[0]), key: parent[0], summary: parent[1] } : null,
      due: more.due === undefined ? null : inDays(more.due),
      reporter: [SAM, KIM, IDA, ALEX][index % 4],
      creator: [SAM, KIM, IDA, ALEX][index % 4],
      created: hoursAgo(hours + 70 + index * 5),
      project: PROJECTS.find((project) => key.startsWith(`${project.key}-`))!,
      isComplete: true,
      hasCustomers: false,
      watching: { isWatching: assignee === ME, count: 1 + (index % 3) },
      others: {},
    };
  },
);

/** What Jira would answer when it is asked for the history of an issue. */
export function historyOf(issue: Issue) {
  const { id, status, priority, assignee, reporter, created, updated } = issue;
  const value = (text: string, id: string | null = null) => ({ id, text });
  const after = (hours: number) => new Date(Date.parse(created!) + hours * HOUR).toISOString();
  const history: HistoryEntry[] = [
    {
      id: `${id} priority`,
      author: reporter,
      created: after(1),
      items: [
        { field: "priority", from: null, to: priority && value(priority.name, priority.id) },
        ...(assignee
          ? [{ field: "assignee", from: null, to: value(assignee.name, assignee.id) }]
          : []),
      ],
    },
  ];
  if (status !== STATUSES.todo) {
    const items = [
      { field: "status", from: value(STATUSES.todo.name), to: value(status.name, status.id) },
    ];
    history.push({ id: `${id} status`, author: assignee, created: after(20), items });
  }
  // An issue that the user has just created has not been through all of this.
  return history.filter((entry) => Date.parse(entry.created) <= Date.parse(updated));
}

export const LABELS = [...new Set(ISSUES.flatMap(({ labels }) => labels))].sort();

const idsOf = (keep: (issue: Issue) => boolean) => ISSUES.filter(keep).map(({ id }) => id);
const isIn = (project: Project) => (issue: Issue) => issue.project === project;

export const BOARDS: Board[] = [
  {
    id: "1",
    name: "Shop sprint",
    projectId: "1",
    kind: "scrum",
    columns: [
      { name: "To do", statusIds: ["1"] },
      { name: "In progress", statusIds: ["2"] },
      { name: "In review", statusIds: ["3"] },
      { name: "Done", statusIds: ["4"] },
    ],
    sprints: [
      {
        id: "1",
        name: "Earl Grey",
        isShortened: false,
        issueIds: idsOf((issue) => isIn(SHOP)(issue) && issue.kind?.name !== "Epic"),
      },
    ],
    swimlanes: null,
  },
  {
    id: "2",
    name: "Kettle repairs",
    projectId: "2",
    kind: "kanban",
    columns: [
      { name: "To do", statusIds: ["1"] },
      { name: "In progress", statusIds: ["2"] },
      { name: "In review", statusIds: ["3"] },
      { name: "Done", statusIds: ["4"] },
    ],
    sprints: [],
    swimlanes: {
      by: "queries",
      lanes: [
        {
          id: "1",
          name: "Urgent",
          issueIds: idsOf(
            ({ project, priority }) =>
              project === KTL && ["Highest", "High"].includes(priority?.name ?? ""),
          ),
        },
      ],
      rest: "Everything Else",
    },
  },
];

const release = (name: string, description: string, days: number | null): Release => ({
  id: name,
  projectId: "2",
  name,
  description,
  start: null,
  date: days === null ? null : inDays(days),
  isReleased: false,
  isArchived: false,
  // The backend counts them.
  issues: { toDo: 0, inProgress: 0, done: 0 },
});

/** The IDs are the names. */
export const RELEASES: Release[] = [
  { ...release("Firmware 2.3", "Quieter, and it whistles in tune.", -24), isReleased: true },
  release("Firmware 2.4", "The kettle finds its way back into the network.", 12),
  release("Firmware 3.0", "", null),
];
const isDone = ({ status }: Issue) => status.category === "done";
const doneKettles = idsOf((issue) => isIn(KTL)(issue) && isDone(issue));
const openKettles = idsOf((issue) => isIn(KTL)(issue) && !isDone(issue));

/** The issues of every list except "My issues", by `listKey`. */
export const LISTS: Record<string, string[]> = {
  sprint: idsOf((issue) => isIn(SHOP)(issue) && issue.kind?.name !== "Epic"),
  recent: ["SHOP-142", "KTL-62", "ROOM-25", "SHOP-96"].map(idOf),
  "project:1": idsOf(isIn(SHOP)),
  "project:2": idsOf(isIn(KTL)),
  "project:3": idsOf(isIn(ROOM)),
  "board:1": BOARDS[0].sprints[0].issueIds,
  "board:2": idsOf(isIn(KTL)),
  "releases:1": [],
  "releases:2": [],
  "releases:3": [],
  "release:Firmware 2.3": doneKettles.slice(1),
  "release:Firmware 2.4": [...doneKettles.slice(0, 1), ...openKettles.slice(0, -2)],
  "release:Firmware 3.0": openKettles.slice(-2),
  "filter:1": idsOf(({ priority, status }) => priority?.id === "1" && status.category !== "done"),
};

const words = (text: string): AdfNode => ({ type: "text", text });
const paragraph = (...content: (string | AdfNode)[]): AdfNode => ({
  type: "paragraph",
  content: content.map((part) => (typeof part === "string" ? words(part) : part)),
});
export const document = (...content: AdfNode[]): AdfNode => ({ type: "doc", version: 1, content });
const plain = (text: string) => document(...text.split("\n\n").map((part) => paragraph(part)));

const DESCRIPTIONS: Record<string, AdfNode> = {
  "SHOP-142": plain(
    "Someone writes a note for a gift, the card is declined, and the second try sends the tea without the note.\n\nThe basket is restored from the last draft, which has no field for the note. The gift wrap is kept, so people only notice when the parcel arrives.",
  ),
  "KTL-58": plain(
    "With the lid open, the steam never reaches the whistle, so nobody hears that the water boils.\n\nThe app already knows that the lid is open. It could ring instead.",
  ),
  "SHOP-151": plain(
    "People ask for this more than for anything else. Green tea at 80 degrees for 2 minutes, black tea at 95 degrees for 4.",
  ),
};

const comment = (id: string, author: Person, hours: number, ...content: AdfNode[]): Comment => ({
  id,
  parentId: null,
  author,
  created: hoursAgo(hours),
  updated: hoursAgo(hours),
  body: document(...content),
  isWaiting: false,
  isInternal: false,
});

const mention = ({ id, name }: Person): AdfNode => ({
  type: "mention",
  attrs: { id, text: `@${name}` },
});

const COMMENTS: Record<string, Comment[]> = {
  "SHOP-142": [
    comment("a", IDA, 26, paragraph("Three people wrote to us about this since Monday.")),
    comment(
      "b",
      SAM,
      5,
      paragraph("The voucher work touches the same table. I can add the column if that helps."),
    ),
    {
      ...comment(
        "c",
        ME,
        0.7,
        paragraph(
          mention(SAM),
          " Yes please. I have the rest, including a test with a declined card.",
        ),
      ),
      parentId: "b",
    },
  ],
  "KTL-58": [
    comment("d", KIM, 20, paragraph("It is louder with the lid closed, but only a bit.")),
    comment("e", KIM, 1.2, paragraph(mention(ME), " Should the app ring, or the kettle itself?")),
  ],
  "SHOP-151": [
    comment(
      "f",
      ALEX,
      2.1,
      paragraph("Looks good. The oolong still says 95 degrees, is that right?"),
    ),
  ],
  "SHOP-139": [
    comment("g", IDA, 8, paragraph("One customer got three reminders on Sunday.")),
    comment("h", IDA, 6.5, paragraph("Now it is four. They have bought the tea by now.")),
  ],
};

type What<K = NewsEvent["kind"]> = K extends NewsEvent["kind"]
  ? Omit<Extract<NewsEvent, { kind: K }>, "id" | "created" | "author" | "isForUser" | "isRead">
  : never;
type News = [key: string, author: Person, hours: number, isForUser: boolean, what: What];

const moved = (from: string, to: string): What => ({ kind: "changed", field: "status", from, to });
/** Repeats a comment from above. */
const said = (commentId: string, text: string, mentionsUser = false): What => ({
  kind: "comment",
  commentId,
  text,
  mentionsUser,
});

const UNREAD: News[] = [
  [
    "KTL-58",
    KIM,
    1.2,
    true,
    said("e", "@Robin Steep Should the app ring, or the kettle itself?", true),
  ],
  ["SHOP-151", ALEX, 2.2, true, moved("In progress", "In review")],
  [
    "SHOP-151",
    ALEX,
    2.1,
    true,
    said("f", "Looks good. The oolong still says 95 degrees, is that right?"),
  ],
  ["KTL-61", SAM, 3, true, { kind: "assigned", to: ME.name, toUser: true, fromUser: false }],
  ["SHOP-139", IDA, 8, true, said("g", "One customer got three reminders on Sunday.")],
  ["SHOP-139", IDA, 6.5, true, said("h", "Now it is four. They have bought the tea by now.")],
  [
    "SHOP-154",
    IDA,
    0.8,
    false,
    { kind: "changed", field: "priority", from: "High", to: "Highest" },
  ],
  ["ROOM-25", IDA, 0.9, false, { kind: "changed", field: "due", from: inDays(3), to: inDays(0) }],
  ["SHOP-149", ALEX, 3.4, false, moved("In progress", "In review")],
];
const READ: News[] = [
  [
    "SHOP-142",
    SAM,
    5,
    true,
    said("b", "The voucher work touches the same table. I can add the column if that helps."),
  ],
  ["SHOP-147", SAM, 5, true, moved("In progress", "In review")],
  ["SHOP-150", ALEX, 7, true, moved("In review", "Done")],
  ["KTL-60", KIM, 11, false, moved("In progress", "In review")],
  ["SHOP-144", SAM, 20, false, moved("In review", "Done")],
  ["KTL-55", KIM, 26, true, moved("In review", "Done")],
];

/** What the others have done, with the ID of the issue. */
export const NEWS: [issueId: string, NewsEvent][] = [UNREAD, READ].flatMap((news) =>
  news.map(([key, author, hours, isForUser, what]): [string, NewsEvent] => [
    idOf(key),
    {
      id: `${key} ${hours}`,
      created: hoursAgo(hours),
      author,
      isForUser,
      isRead: news === READ,
      ...what,
    },
  ]),
);

export const DASHBOARDS: Dashboard[] = [
  {
    id: "1",
    name: "Morning round",
    columns: [
      [
        { source: { kind: "mine" }, rows: 10 },
        { source: { kind: "project", id: "3" }, rows: 5 },
      ],
      [
        { source: { kind: "filter", id: "1" }, rows: 5 },
        { source: { kind: "board", id: "1" }, rows: 5 },
        { source: { kind: "saved", id: 1 }, rows: 5 },
      ],
    ],
  },
];

/** What Jira has to allow here. */
const FORM_OF_ISSUE: Form = {
  fields: [{ id: "reporter", name: "Reporter", type: "person", isRequired: false }],
  canEdit: true,
  isGeneral: false,
};
export const FIX_VERSIONS = { id: "fixVersions", name: "Fix versions", type: "versions" } as const;
export const FLAG = { id: "flagged", name: "Flagged", type: "choices" } as const;
const COMPONENTS = { id: "components", name: "Components", type: "components" } as const;
/** The only project with releases has components as well. */
const FORM_OF_KETTLE: Form = {
  ...FORM_OF_ISSUE,
  fields: [
    ...FORM_OF_ISSUE.fields,
    { ...FIX_VERSIONS, isRequired: false },
    { ...COMPONENTS, isRequired: false },
  ],
};

export const formOf = (projectId: string | undefined) =>
  projectId === KTL.id ? FORM_OF_KETTLE : FORM_OF_ISSUE;

export const COMPONENT_OPTIONS: FieldOption[] = ["App", "Base station", "Firmware", "Lid"].map(
  (name) => ({ id: name, name }),
);

export const LINK_TYPES: LinkType[] = [
  { id: "1", outward: "blocks", inward: "is blocked by" },
  { id: "2", outward: "relates to", inward: "relates to" },
];

const PICTURES: Record<string, Attachment[]> = {
  "SHOP-142": [
    {
      id: "p1",
      name: "gift-note.png",
      size: 84_000,
      author: IDA.name,
      authorId: IDA.id,
      created: hoursAgo(26),
      isImage: true,
      mediaId: null,
    },
    {
      id: "p2",
      name: "payment-log.txt",
      size: 3_200,
      author: SAM.name,
      authorId: SAM.id,
      created: hoursAgo(5),
      isImage: false,
      mediaId: null,
    },
  ],
};

export const RIGHTS = { canEdit: true, canDelete: true };

function releasesOf(issueId: string): FilledField[] {
  const content = RELEASES.filter(({ id }) => LISTS[`release:${id}`].includes(issueId)).map(
    ({ id, name }) => ({ id, name }),
  );
  return content.length > 0 ? [{ ...FIX_VERSIONS, value: { kind: "choices", content } }] : [];
}

export function contentOf(issue: Issue): Content {
  const linked = (key: string) => {
    const { id, summary, status } = ISSUES[Number(idOf(key)) - 1];
    return { id, key, summary, status };
  };
  return {
    attachments: PICTURES[issue.key] ?? [],
    links:
      issue.key === "SHOP-142"
        ? [
            { id: "l1", relation: "is blocked by", issue: linked("SHOP-153") },
            { id: "l2", relation: "relates to", issue: linked("SHOP-150") },
          ]
        : [],
    webLinks:
      issue.key === "SHOP-142"
        ? [
            {
              id: "w1",
              url: "https://design.example.com/checkout/gift-note",
              host: "design.example.com",
              title: "Design of the gift note",
              summary: null,
              relation: null,
              app: null,
            },
            {
              id: "w2",
              url: "https://wiki.example.com/pages/viewpage.action?pageId=1201",
              host: "wiki.example.com",
              title: "Page",
              summary: null,
              relation: "mentioned in",
              app: "Confluence",
            },
          ]
        : [],
    fields: releasesOf(issue.id),
    form: formOf(issue.project?.id),
    rights: RIGHTS,
    deletable: "all",
    subtasks: ISSUES.filter(({ parent, kind }) => parent?.id === issue.id && kind?.isSubtask).map(
      ({ key }) => linked(key),
    ),
  };
}

const TRANSITIONS: Transition[] = Object.values(STATUSES).map((to) => ({
  to,
  needsInput: false,
  resolutions:
    to.category === "done"
      ? ["Done", "Won't do", "Duplicate"].map((name) => ({ id: name, name }))
      : [],
  fields: [],
  optional: [],
  hasUnknownForm: false,
}));

export function detailsOf(issue: Issue): IssueDetails {
  const comments = COMMENTS[issue.key] ?? [];
  return {
    ...issue,
    detailsFrom: issue.updated,
    description: DESCRIPTIONS[issue.key] ?? null,
    transitions: TRANSITIONS,
    comments,
    commentCount: comments.length,
    content: contentOf(issue),
    ownComments: { userId: ME.id, ...RIGHTS, edits: [] },
    tabs: null,
  };
}
