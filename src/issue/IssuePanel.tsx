import {
  memo,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  openIssue,
  readIssue,
  type Attachment,
  type CommentText,
  type DraftField,
  type InboxItem,
  type Issue,
} from "../backend";
import type { EditorHandle } from "../editor/Editor";
import { useNews } from "../inbox/useNews";
import { WhatIsNew } from "../inbox/WhatIsNew";
import { ACTIONS, actionKey, useActions, useProvide } from "../shared/actions";
import { commentDraftName, editedIn, editOf, repliedTo, useUnsent } from "../shared/drafts";
import { FlagIcon } from "../shared/FlagIcon";
import {
  BranchIcon,
  CloseIcon,
  ExpandIcon,
  ExternalIcon,
  LinkIcon,
  ShrinkIcon,
  SidebarIcon,
  SubtaskIcon,
} from "../shared/icons";
import { hasNoFocus, isForTab } from "../shared/keys";
import { FilesContext, type ShownImage } from "../shared/Media";
import { keepOpened, MemoryContext } from "../shared/saved";
import { ActionButton, tip } from "../shared/Tooltip";
import type { IssueLink } from "../shared/urls";
import { SETTLED, useIssue } from "../shared/useIssue";
import { peopleOf } from "../shared/valuePickers";
import type { Spot } from "../shell/history";
import { Activity, type CommentAction } from "./Activity";
import { AddWebLink } from "./AddWebLink";
import { Attachments } from "./Attachments";
import { CommentForm } from "./CommentForm";
import { Description, isCurrent, LongText } from "./Description";
import { Fields } from "./Fields";
import { FlagButton } from "./FlagButton";
import { FileViewer } from "./FileViewer";
import { usesOf, type LoadedComments } from "./fileUses";
import { IssueLinks } from "./IssueLinks";
import { useIncomingFiles } from "./incomingFiles";
import { LinkPicker } from "./LinkPicker";
import { Links } from "./Links";
import { FieldRows, LongField, longTextsOf, tabOf, tabsOf } from "./MoreFields";
import { Summary } from "./Summary";
import { isOwn, threadIdOf } from "./threads";
import { TabSwitch } from "./TabSwitch";
import { UploadsContext } from "./uploads";
import { WatchButton } from "./WatchButton";
import { WebLinks } from "./WebLinks";
import { useActivityView } from "./useActivityView";
import { useFiles } from "./useFiles";
import { saveSpot, useSpot } from "./useSpot";
import "./IssuePanel.css";

/** The page keeps the first visible one of these in its place when its width changes. */
const LANDMARKS = "h1, h2, li, tr, form, .rich-text > *, .rich-text p";

interface Props {
  id: string;
  /** What the list or the search already knows, so that the issue is there at once. */
  known?: Issue;
  /** The address of Jira. Missing while the login is unknown. */
  site: string | null;
  /** Where the page starts instead of at the top. Another object asks for it again. */
  comment?: { id: string };
  spot: Spot;
  /** What others have done lately. */
  inboxItem: InboxItem | undefined;
  /** The title of the list that the issue covers. */
  back: string | undefined;
  /** Whether it covers the list because the user wants that. */
  isFull: boolean;
  /** Whether it has a tab of its own, without a list. */
  isAlone: boolean;
}

/** The open issue. It stays the same panel while the user moves through the list. */
export const IssuePanel = memo(function IssuePanel(props: Props) {
  const { id, known, site, comment: wanted, spot, inboxItem, back, isFull, isAlone } = props;
  const actions = useActions();
  const { shell } = actions;
  const memory = use(MemoryContext);
  const scroller = useRef<HTMLElement>(null);
  const facts = useRef<HTMLDivElement>(null);
  const summaryField = useRef<HTMLTextAreaElement>(null);
  /** Of the description, another long text or a comment. Only one of them is open. */
  const longTextField = useRef<EditorHandle>(null);
  const commentField = useRef<EditorHandle>(null);
  const replyField = useRef<EditorHandle>(null);
  const { details, error, isLoading, loadError, retry } = useIssue(id, { withForm: true });
  const news = useNews(id, inboxItem);
  const freshComments = new Set(
    news.flatMap((event) => (event.kind === "comment" ? event.commentId : [])),
  );
  const issue = details ?? (known?.id === id ? known : undefined);

  /** The text field that is open. Comments always have theirs. */
  const [editing, setEditing] = useState<{ id: string; field: DraftField }>();
  if (editing && editing.id !== id) setEditing(undefined);
  function edit(field: DraftField) {
    setEditing({ id, field });
    // It stays open without the focus when it contains a new text.
    if (editing?.field !== field) return;
    (field === "summary" ? summaryField : longTextField).current?.focus();
  }
  const focusPage = useCallback(() => scroller.current?.focus({ preventScroll: true }), []);
  function keepPlace(change: () => void) {
    const page = scroller.current!;
    const { top } = page.getBoundingClientRect();
    const visible = [...page.querySelectorAll(LANDMARKS)].filter(
      // The fields can stay in sight while the texts scroll.
      (element) =>
        !facts.current?.contains(element) && element.getBoundingClientRect().bottom > top,
    );
    // The comments can be next to the other texts, which count first.
    const texts = visible.filter((element) => !element.closest(".activity"));
    const candidates = texts.length > 0 ? texts : visible;
    // Of a list and its items, it is the item at the top of the page.
    const landmark =
      candidates.findLast((element) => element.getBoundingClientRect().top <= top) ?? candidates[0];
    if (!landmark || page.scrollTop === 0) return change();
    const before = landmark.getBoundingClientRect().top;
    change();
    page.scrollTop += landmark.getBoundingClientRect().top - before;
    saveSpot(page, spot);
  }
  function leaveText() {
    if (openText) setChosenTab(tab?.name);
    setEditing(undefined);
    // The comment stays open alongside either editor. Saving takes a while, and the user can have gone
    // to the other half.
    const other = editedComment === undefined ? ".activity" : ".activity form";
    if (shell.isActive() && !document.activeElement?.closest(other)) focusPage();
  }

  const content = details?.content;
  const drafts = useUnsent(id);
  const unsent = [...drafts.keys()];
  const longTexts = longTextsOf(content, [...drafts.values()]);
  const tabs = tabsOf(details);
  /** By name, so that it stays when the user moves on to an issue of another type. */
  const [chosenTab, setChosenTab] = useState<string>();
  /** The ID of the comment whose text is open. */
  const editedComment = editing && editedIn(editing.field);
  const openText =
    editing?.field === "summary" || editedComment !== undefined ? undefined : editing?.field;
  /** `undefined` for the first one. A text that is open decides, even if its tab is new. */
  const tab = openText ? tabOf(tabs, openText) : tabs.find(({ name }) => name === chosenTab);
  function showTab(name: string | undefined) {
    // What the user has written stays unsent.
    if (openText) setEditing(undefined);
    setChosenTab(name);
  }
  const shownTexts = longTexts.filter(
    ({ id, text }) =>
      tabOf(tabs, id) === tab && (text !== null || openText === id || unsent.includes(id)),
  );
  const nameOf = (field: DraftField) =>
    commentDraftName(field) ?? longTexts.find(({ id }) => id === field)?.name ?? field;
  const unsentNames = [...new Set(unsent.map(nameOf))];
  const [first] = unsent;
  const activity = useActivityView(wanted);
  const comment = details
    ? () => {
        // The history hides the field.
        if (activity.view === "history") flushSync(() => activity.show("comments"));
        commentField.current?.focus();
      }
    : undefined;

  /** The thread whose text field the user has used last. Those with a text stay open anyway. */
  const [replying, setReplying] = useState<{ id: string; to: string }>();
  if (replying && replying.id !== id) setReplying(undefined);
  const unsentReplies = unsent.flatMap((field) => repliedTo(field) ?? []);
  function reply(to: string) {
    flushSync(() => {
      closeCover();
      if (activity.view === "history") activity.show("comments");
      setReplying({ id, to });
    });
    replyField.current?.focus();
  }
  function leaveReply(to: string) {
    setReplying((current) => (current?.to === to ? undefined : current));
    focusPage();
  }
  function editComment(commentId: string) {
    // The history hides it.
    if (activity.view === "history") flushSync(() => activity.show("comments"));
    edit(editOf(commentId));
  }
  const edits = new Map<string, CommentText | undefined>();
  if (editedComment !== undefined) edits.set(editedComment, undefined);
  for (const [field, { before }] of drafts) {
    const commentId = editedIn(field);
    if (commentId === undefined) continue;
    edits.set(commentId, before?.field === "commentText" ? before.value : undefined);
  }
  function continueText(field: DraftField) {
    if (field === "comment") return comment;
    const commentId = editedIn(field);
    if (commentId !== undefined) return () => editComment(commentId);
    const to = repliedTo(field);
    return () => (to === undefined ? edit(field) : reply(to));
  }
  function switchActivity() {
    leaveSpot();
    flushSync(activity.showNext);
    scroller.current?.querySelector(".activity")?.scrollIntoView({ block: "start" });
  }

  function editDescription() {
    if (!details) return;
    // The draft knows what it was based on.
    const canEdit = unsent.includes("description") || isCurrent(details);
    return canEdit ? () => edit("description") : undefined;
  }

  const awaited = useRef<Promise<string>>(undefined);
  async function openOther({ key, commentId }: IssueLink, inTab?: boolean) {
    const opening = openIssue(memory.account, key);
    if (!inTab) awaited.current = opening;
    const other = await readIssue(memory.account, await opening);
    if (inTab) return other && shell.openInTab(other, commentId);
    // Asking Jira takes a while, and the user may have gone on.
    const isCurrent = awaited.current === opening && actions.parts.panel?.issue?.id === id;
    if (other && isCurrent) shell.open(other, true, commentId);
  }

  /** What lies on top of the page. */
  const [cover, setCover] = useState<{
    id: string;
    shows:
      | ShownImage
      | Attachment
      | "linkPicker"
      | "addWebLink"
      | "deleteAttachment"
      | CommentAction;
  }>();
  if (cover && cover.id !== id) setCover(undefined);
  const closeCover = () => setCover(undefined);
  const linkButton = useRef<HTMLButtonElement>(null);

  const show = (file: ShownImage | Attachment) => setCover({ id, shows: file });
  const { loading, showFile, openFile, saveFile, deleteFile, openInJira } = useFiles(id, show);
  const loadedComments = useRef<LoadedComments>(null);
  const uploads = use(UploadsContext);
  const fileInput = useRef<HTMLInputElement>(null);
  const incoming = useIncomingFiles((files, hasFolder) => {
    if (issue) uploads.add(issue, files);
    if (hasFolder) shell.tell(Promise.reject("Jira takes no folders. Compress them first."));
  });
  const attach = details ? () => fileInput.current?.click() : undefined;
  const link = details ? () => setCover({ id, shows: "linkPicker" }) : undefined;
  const webLink = details ? () => setCover({ id, shows: "addWebLink" }) : undefined;
  const own = details?.ownComments;
  const deletable = (content?.attachments ?? []).filter(
    ({ authorId }) =>
      content?.deletable === "all" || (content?.deletable === "own" && authorId === own?.userId),
  );
  // The older ones are not here yet.
  const hasOwn =
    !!details &&
    (details.commentCount > details.comments.length ||
      details.comments.some((comment) => isOwn(comment, details.ownComments)));
  const choose = (action: CommentAction, isPossible: boolean | undefined) =>
    isPossible ? () => setCover({ id, shows: action }) : undefined;

  const parent = issue?.parent;
  const openParent = parent ? (inTab?: boolean) => shell.tell(openOther(parent, inTab)) : undefined;
  const coversView = back !== undefined || isAlone;
  useProvide("panel", {
    issue,
    focus: focusPage,
    hasFocus: () => scroller.current!.contains(document.activeElement),
    keepPlace,
    coversView,
    isFull,
    isAlone,
    editSummary: issue && (() => edit("summary")),
    editDescription: editDescription(),
    comment,
    reply: choose(
      "reply",
      details?.comments.some((comment) => threadIdOf(comment) !== undefined),
    ),
    editComment: choose("edit", hasOwn && own?.canEdit),
    deleteComment: choose("delete", hasOwn && own?.canDelete),
    switchActivity: details ? switchActivity : undefined,
    editField: details && isCurrent(details) ? edit : undefined,
    continueText: first === undefined ? undefined : continueText(first),
    openParent,
    attach,
    deleteAttachment:
      deletable.length > 0 ? () => setCover({ id, shows: "deleteAttachment" }) : undefined,
    link,
    webLink,
  });

  const people = peopleOf(memory.account, id);
  const isBeside = !coversView;

  // After a restart, or when what had the focus is gone, the arrow keys should scroll the page.
  useEffect(() => {
    if (coversView && hasNoFocus() && shell.isActive()) focusPage();
  }, [coversView, spot, focusPage, shell]);

  const isGone = details === null;
  const leaveGone = useEffectEvent(shell.leaveGoneIssue);
  useEffect(() => {
    if (isGone) leaveGone(id);
  }, [isGone, id]);

  // Every visit has another one, also those to the same issue.
  useLayoutEffect(
    () => () => {
      awaited.current = undefined;
    },
    [spot],
  );
  const leaveSpot = useSpot(scroller, spot, wanted, issue !== undefined);

  // Issues the user only passes on the way to another one do not count as opened.
  useEffect(() => {
    const timer = setTimeout(() => keepOpened(memory, id), SETTLED);
    return () => clearTimeout(timer);
  }, [id, memory]);

  return (
    <section ref={incoming.page} className="issue-panel" aria-label="Open issue">
      <header className="toolbar" data-tauri-drag-region="deep">
        {isAlone && (
          <ActionButton action="sidebar">
            <SidebarIcon />
          </ActionButton>
        )}
        {back !== undefined && (
          <button type="button" onClick={shell.closeIssue}>
            ‹ {back}
          </button>
        )}
        {parent && (
          // The list of fields has it too, but not always in sight.
          <span className="parent muted">
            <button
              type="button"
              aria-label={`Parent ${parent.key} ${parent.summary}`}
              {...tip(`Open parent: ${parent.summary || parent.key}`, "openParent")}
              onClick={(event) => openParent?.(isForTab(event))}
            >
              {parent.key}
            </button>
            ›
          </span>
        )}
        <button
          type="button"
          className="key"
          {...tip("Copy key", "copyKey")}
          onClick={() => actions.run("copyKey")}
        >
          {issue?.key}
        </button>
        {issue?.isFlagged && !issue.impediment && (
          <span className="flagged">
            <FlagIcon /> <span>Flagged</span>
          </span>
        )}
        {issue && issue.impediment !== null && <FlagButton isFlagged={issue.impediment} />}
        {unsent.length > 0 && (
          <button
            type="button"
            className="unsent"
            {...tip(`Continue the ${unsentNames.join(" and ")}`)}
            onClick={() => actions.run("continueText")}
          >
            Unsent text
          </button>
        )}
        <span className="space" />
        {issue?.watching && <WatchButton watching={issue.watching} />}
        {issue && ACTIONS.createSubtask.prepare?.(actions.context(issue)) && (
          <ActionButton action="createSubtask" onClick={() => actions.run("createSubtask", issue)}>
            <SubtaskIcon />
          </ActionButton>
        )}
        <ActionButton action="copyLink">
          <LinkIcon />
        </ActionButton>
        <ActionButton action="copyBranch">
          <BranchIcon />
        </ActionButton>
        <ActionButton action="openInJira">
          <ExternalIcon />
        </ActionButton>
        {(isFull || isBeside) && (
          <ActionButton action="fullView" aria-pressed={isFull}>
            {isFull ? <ShrinkIcon /> : <ExpandIcon />}
          </ActionButton>
        )}
        {isBeside && (
          <ActionButton action="close">
            <CloseIcon />
          </ActionButton>
        )}
      </header>
      <article ref={scroller} className="issue" tabIndex={-1} aria-label={issue?.key}>
        {issue && (
          <div className="issue-content" data-issue={id}>
            <div className="issue-head">
              <WhatIsNew
                events={news}
                onShowComment={(commentId) => shell.open(issue, true, commentId)}
              />
              <Summary
                key={id}
                issue={issue}
                isEditing={editing?.field === "summary"}
                onEdit={() => edit("summary")}
                onClose={() => setEditing(undefined)}
                onLeave={leaveText}
                field={summaryField}
              />
            </div>
            <IssueLinks site={site} onOpen={(link, inTab) => shell.tell(openOther(link, inTab))}>
              <FilesContext
                value={{
                  issueId: id,
                  attachments: content?.attachments,
                  showImage: show,
                  showFile,
                  openInJira,
                }}
              >
                <div ref={facts} className="facts">
                  <Fields issue={issue} content={content} tabs={tabs} />
                </div>
                <div className="issue-body">
                  {error !== undefined && <p role="alert">The issue could not be read: {error}</p>}
                  {loadError !== undefined && (
                    <p className="not-loaded" role="alert">
                      The details could not be loaded: {loadError}{" "}
                      <button type="button" onClick={retry}>
                        Try again
                      </button>
                    </p>
                  )}
                  {details && (
                    <>
                      {tabs.length > 0 && (
                        <TabSwitch
                          first={details.tabs![0].name}
                          others={tabs}
                          shown={tab?.name}
                          onShow={showTab}
                        />
                      )}
                      {tab ? (
                        <dl>
                          <FieldRows
                            issue={details}
                            fields={tab.fields.filter(
                              (field) => !shownTexts.some(({ id }) => id === field.id),
                            )}
                            form={content?.form}
                          />
                        </dl>
                      ) : (
                        <Description
                          key={`description ${id}`}
                          details={details}
                          people={people}
                          isLoading={isLoading}
                          isEditing={editing?.field === "description"}
                          onEdit={() => edit("description")}
                          onLeave={leaveText}
                          field={longTextField}
                        />
                      )}
                      {shownTexts.map((field) => (
                        <LongField
                          key={`${field.id} ${id}`}
                          field={field}
                          details={details}
                          people={people}
                          isEditing={editing?.field === field.id}
                          onEdit={() => edit(field.id)}
                          onLeave={leaveText}
                          editor={longTextField}
                        />
                      ))}
                      <Attachments
                        key={`attachments ${id}`}
                        issueId={id}
                        attachments={content?.attachments ?? []}
                        loading={loading}
                        onShow={showFile}
                        onOpen={openFile}
                        onSave={saveFile}
                        deletable={deletable}
                        onDelete={deleteFile}
                        usesOf={(attachment) =>
                          usesOf(attachment, details, loadedComments.current!, site)
                        }
                        isChoosing={cover?.shows === "deleteAttachment"}
                        onChosen={closeCover}
                        onLeave={focusPage}
                      />
                      {content && (
                        <Links
                          key={`links ${id}`}
                          issueId={id}
                          content={content}
                          onOpen={(other, inTab) => shell.tell(openOther(other, inTab))}
                          onRemoved={focusPage}
                        />
                      )}
                      {content && (
                        <WebLinks
                          key={`web links ${id}`}
                          issueId={id}
                          updated={isLoading ? undefined : details.updated}
                          links={content.webLinks}
                          onRemoved={focusPage}
                        />
                      )}
                      <p className="add-content">
                        <button type="button" onClick={attach}>
                          Attach files <kbd>{actionKey(ACTIONS.attach)}</kbd>
                        </button>
                        <button ref={linkButton} type="button" onClick={link}>
                          Link an issue <kbd>{actionKey(ACTIONS.link)}</kbd>
                        </button>
                        <button type="button" onClick={webLink}>
                          Add a web link
                        </button>
                      </p>
                    </>
                  )}
                </div>
                {details && (
                  <Activity
                    key={`activity ${id}`}
                    view={activity.view}
                    onShow={activity.show}
                    details={details}
                    isCurrent={!isLoading && loadError === undefined}
                    fresh={freshComments}
                    wanted={wanted}
                    spot={spot}
                    onLeave={focusPage}
                    replyingTo={new Set([...unsentReplies, ...(replying ? [replying.to] : [])])}
                    onReply={reply}
                    edits={edits}
                    editing={editedComment}
                    onEdit={editComment}
                    onDeleted={(commentId) => {
                      if (commentId === editedComment) setEditing(undefined);
                    }}
                    editForm={(comment, isOpen) => (
                      <LongText
                        details={details}
                        people={people}
                        label="Edit comment"
                        draft={editOf(comment.id)}
                        text={comment.body}
                        toEdit={(body) => ({
                          field: "commentText",
                          value: { ...comment, body },
                        })}
                        canEdit={false}
                        isRequired
                        takesPictures
                        isEditing={isOpen}
                        onEdit={() => editComment(comment.id)}
                        onLeave={leaveText}
                        field={longTextField}
                      />
                    )}
                    choosing={
                      typeof cover?.shows === "string" &&
                      cover.shows !== "linkPicker" &&
                      cover.shows !== "addWebLink" &&
                      cover.shows !== "deleteAttachment"
                        ? cover.shows
                        : undefined
                    }
                    onChosen={closeCover}
                    loaded={loadedComments}
                    replyForm={(thread) => (
                      <CommentForm
                        details={details}
                        people={people}
                        field={replying?.to === thread.id ? replyField : undefined}
                        thread={thread}
                        onFocus={() => {
                          // Without that, it would be gone once the user has deleted its text.
                          if (replying?.to !== thread.id) setReplying({ id, to: thread.id });
                        }}
                        onLeave={() => leaveReply(thread.id)}
                      />
                    )}
                  >
                    <CommentForm
                      details={details}
                      people={people}
                      field={commentField}
                      onLeave={focusPage}
                    />
                  </Activity>
                )}
              </FilesContext>
            </IssueLinks>
          </div>
        )}
      </article>
      {incoming.isOver && <div className="drop-cover">Drop to attach to {issue?.key}</div>}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        aria-label="Files to attach"
        onChange={({ currentTarget }) => {
          if (issue) uploads.add(issue, [...(currentTarget.files ?? [])]);
          // Otherwise, choosing the same file again would do nothing.
          currentTarget.value = "";
        }}
      />
      {cover && typeof cover.shows === "object" && (
        <FileViewer
          issueId={id}
          file={cover.shows}
          onOpen={openFile}
          onSave={saveFile}
          onOpenInJira={openInJira}
          onClose={closeCover}
        />
      )}
      {cover?.shows === "linkPicker" && issue && (
        <LinkPicker
          issue={issue}
          links={content?.links ?? []}
          anchor={linkButton.current ?? undefined}
          onClose={closeCover}
        />
      )}
      {cover?.shows === "addWebLink" && issue && (
        <AddWebLink key={id} issue={issue} onClose={closeCover} />
      )}
    </section>
  );
});
