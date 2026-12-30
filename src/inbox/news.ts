// Puts into words what others have done.
import type { ChangedField, InboxItem, NewsEvent, Person } from "../backend";
import { shortDay } from "../shared/dates";
import type { Quote } from "../shared/IssuePreview";

/** One or more events that belong together, as a sentence that starts with `who`. */
export interface Piece {
  person: Person | null;
  who: string;
  text: string;
  /** What they have written. */
  quote?: string;
  /** Of the latest event. */
  created: string;
  /** The latest comment, where it is about one. */
  commentId?: string;
}

const list = new Intl.ListFormat("en-GB");

type Of<K extends NewsEvent["kind"]> = Extract<NewsEvent, { kind: K }>;

const nameOf = (person: Person | null) => person?.name ?? "Someone";

/** Every event in as few words as possible, beginning with what matters most to the user. */
export function describe(events: NewsEvent[]): Piece[] {
  const pick = <K extends NewsEvent["kind"]>(kind: K) =>
    events.filter((event): event is Of<K> => event.kind === kind);
  const created = pick("created");
  const comments = pick("comment");
  const changes = pick("changed");
  const mentions = events.filter(isMention);
  const isStatus = ({ field }: Of<"changed">) => field === "status";
  return [
    ...lastOf(mentions, mentioned),
    ...lastOf(pick("assigned"), assigned),
    ...enteredBy(pick("entered")),
    ...lastOf(
      created.filter((event) => !event.mentionsUser),
      createdBy,
    ),
    ...commented(comments.filter((event) => !event.mentionsUser)),
    ...moved(changes.filter(isStatus)),
    ...changed(events.filter(isOtherChange)),
  ];
}

/** The same as one line. A name is not repeated. */
export const sentence = (pieces: Piece[]) =>
  pieces
    .map(({ who, text, quote }, index) => {
      const name = index > 0 && pieces[index - 1].who === who ? "" : `${who} `;
      return `${name}${text}${quote ? `: “${quote}”` : ""}`;
    })
    .join(" · ");

const isMention = (event: NewsEvent) =>
  event.kind === "mentioned" || ("mentionsUser" in event && event.mentionsUser);

const piece = (event: NewsEvent, text: string): Piece => ({
  person: event.author,
  who: nameOf(event.author),
  text,
  created: event.created,
});

function lastOf<T extends NewsEvent>(events: T[], describe: (event: T, count: number) => Piece) {
  const last = events.at(-1);
  return last ? [describe(last, events.length)] : [];
}

function mentioned(event: NewsEvent, count: number): Piece {
  const text = count > 1 ? `mentioned you ${count} times` : "mentioned you";
  if (event.kind !== "comment") {
    return piece(
      event,
      event.kind === "created" ? "mentioned you in a new issue" : `${text} in the description`,
    );
  }
  return { ...piece(event, text), quote: event.text, commentId: event.commentId };
}

function assigned(event: Of<"assigned">): Piece {
  if (event.toUser) return piece(event, "assigned this to you");
  if (event.to === null)
    return piece(event, event.fromUser ? "unassigned you" : "removed the assignee");
  const text = event.to === event.author?.name ? "took this over" : `assigned this to ${event.to}`;
  return piece(event, event.fromUser ? `${text} instead of you` : text);
}

/** Everyone has a sentence of their own, the latest last. */
function enteredBy(events: Of<"entered">[]): Piece[] {
  const people = new Set(events.map(({ author }) => author?.id));
  return [...people].flatMap((id) => {
    const own = events.filter(({ author }) => author?.id === id);
    const fields = list.format(new Set(own.map(({ field }) => field)));
    return lastOf(own, (event) => piece(event, `added you as ${fields}`));
  });
}

function createdBy(event: Of<"created">): Piece {
  if (event.assignsUser) return piece(event, "created this for you");
  return piece(event, event.userAs ? `created this with you as ${event.userAs}` : "created this");
}

function commented(comments: Of<"comment">[]): Piece[] {
  return lastOf(comments, (last, count) => {
    const names = [...new Set(comments.map(({ author }) => nameOf(author)).reverse())];
    return {
      ...piece(last, count === 1 ? "commented" : `wrote ${count} comments`),
      who: list.format(
        names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} others`] : names,
      ),
      quote: last.text,
      commentId: last.commentId,
    };
  });
}

/** Only where it was and where it is now, whatever happened in between. */
function moved(changes: Of<"changed">[]): Piece[] {
  return lastOf(changes, (last) => {
    const { from } = changes[0];
    const isBack = from === last.to;
    return piece(last, `moved this ${from && !isBack ? `from ${from} ` : ""}to ${last.to}`);
  });
}

const NOUNS: Record<ChangedField, string> = {
  status: "status",
  priority: "priority",
  due: "due date",
  summary: "summary",
  description: "description",
  attachment: "attachments",
  sprint: "sprint",
};

type OtherChange = Of<"changed"> | Of<"fieldChanged">;

const isOtherChange = (event: NewsEvent): event is OtherChange =>
  event.kind === "fieldChanged" || (event.kind === "changed" && event.field !== "status");

const nounOf = (event: OtherChange) =>
  event.kind === "changed" ? `the ${NOUNS[event.field]}` : event.field;

function changed(changes: OtherChange[]): Piece[] {
  return lastOf(changes, (last, count) => {
    const nouns = list.format(new Set(changes.map(nounOf)));
    return piece(last, count === 1 ? changedOne(last) : `changed ${nouns}`);
  });
}

function changedOne(event: OtherChange) {
  if (event.kind === "fieldChanged") {
    return `changed ${event.field}${event.to === null ? "" : ` to ${event.to}`}`;
  }
  const { field, from, to } = event;
  switch (field) {
    case "summary":
      return "changed the summary";
    case "description":
      return "changed the description";
    case "attachment":
      return to === null ? `removed ${from}` : `attached ${to}`;
    case "due":
      return to === null ? "removed the due date" : `changed the due date to ${shortDay(to)}`;
    default:
      return to === null ? `removed the ${NOUNS[field]}` : `changed the ${NOUNS[field]} to ${to}`;
  }
}

const unreadOf = ({ events }: InboxItem) => events.filter(({ isRead }) => !isRead);

export const isUnread = (item: InboxItem) => unreadOf(item).length > 0;

/** What the row of an issue is about: everything new, or else the last thing that happened. */
export function latestNews(item: InboxItem) {
  const unread = unreadOf(item);
  return unread.length > 0 ? unread : item.events.slice(-1);
}

/** The comment that the row quotes. Of several, it is the first one in the sentence. */
export function quoteOf(item: InboxItem): Quote | undefined {
  for (const { commentId, person, created, quote = "" } of describe(latestNews(item))) {
    if (commentId !== undefined) return { commentId, author: person, created, text: quote };
  }
}

export type Section = "forUser" | "others" | "read";

export function sectionOf(item: InboxItem): Section {
  const unread = unreadOf(item);
  if (unread.length === 0) return "read";
  return unread.some(({ isForUser }) => isForUser) ? "forUser" : "others";
}
