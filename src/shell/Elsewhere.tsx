// What a half of the window shows instead of its list or issue, such as while the other half has the
// same one. Both would share the text that is not sent yet and the place in the list.
import { useRef, type ReactNode } from "react";
import { useActions, useProvide } from "../shared/actions";
import { Message, Page } from "../shared/Page";
import { useIssueRow } from "../shared/saved";
import type { OpenIssue } from "./history";

const Elsewhere = ({ name }: { name: string }) => (
  <Message title={`${name} is open in the other half`} action="otherHalf" />
);

export const ListElsewhere = ({ name }: { name: string }) => (
  <ListNote name={name}>
    <Elsewhere name={name} />
  </ListNote>
);

export const IssueElsewhere = (props: Pick<IssueNoteProps, "issue" | "back">) => (
  <IssueNote {...props} isFull={false} isAlone={props.back === undefined}>
    {(key) => <Elsewhere name={key} />}
  </IssueNote>
);

/** Enter tries again where something has failed. */
const focusNote = (note: HTMLElement | null) =>
  (note?.querySelector<HTMLElement>("[data-retry]") ?? note)?.focus();

/** Stands in for a list. */
export function ListNote({ name, children }: { name: string; children: ReactNode }) {
  const page = useRef<HTMLDivElement>(null);
  useProvide("view", { focus: () => focusNote(page.current) });
  return (
    <Page title={name}>
      <div ref={page} className="list-note" tabIndex={-1}>
        {children}
      </div>
    </Page>
  );
}

export interface IssueNoteProps {
  issue: OpenIssue;
  /** The title of the list that the issue covers. */
  back: string | undefined;
  /** Whether it covers the list because the user wants that. */
  isFull: boolean;
  /** Whether it has a tab of its own, without a list. */
  isAlone: boolean;
  children: (key: string) => ReactNode;
}

/** Stands in for an open issue. */
export function IssueNote({ issue, back, isFull, isAlone, children }: IssueNoteProps) {
  const { shell } = useActions();
  const { key } = useIssueRow(issue.id) ?? issue.known ?? { key: "The issue" };
  const page = useRef<HTMLElement>(null);
  useProvide("panel", {
    focus: () => focusNote(page.current),
    hasFocus: () => page.current!.contains(document.activeElement),
    keepPlace: (change) => change(),
    coversView: back !== undefined || isAlone,
    isFull,
    isAlone,
  });
  return (
    <section ref={page} className="issue-panel" aria-label="Open issue" tabIndex={-1}>
      <header className="toolbar" data-tauri-drag-region="deep">
        {back !== undefined && (
          <button type="button" onClick={shell.closeIssue}>
            ‹ {back}
          </button>
        )}
      </header>
      {children(key)}
    </section>
  );
}
