// What a half of the window shows while the other one has the same list or issue. Both would share the
// text that is not sent yet and the place in the list.
import { useRef } from "react";
import { useActions, useProvide } from "../shared/actions";
import { Message, Page } from "../shared/Page";
import { useIssueRow } from "../shared/saved";
import type { OpenIssue } from "./history";

const Elsewhere = ({ name }: { name: string }) => (
  <Message title={`${name} is open in the other half`} action="otherHalf" />
);

export function ListElsewhere({ name }: { name: string }) {
  const page = useRef<HTMLDivElement>(null);
  useProvide("view", { focus: () => page.current?.focus() });
  return (
    <Page title={name}>
      <div ref={page} className="list-elsewhere" tabIndex={-1}>
        <Elsewhere name={name} />
      </div>
    </Page>
  );
}

interface Props {
  issue: OpenIssue;
  /** The title of the list that the issue covers. */
  back: string | undefined;
}

export function IssueElsewhere({ issue, back }: Props) {
  const { shell } = useActions();
  const { key } = useIssueRow(issue.id) ?? issue.known ?? { key: "The issue" };
  const page = useRef<HTMLElement>(null);
  useProvide("panel", {
    focus: () => page.current?.focus(),
    hasFocus: () => page.current!.contains(document.activeElement),
    keepPlace: (change) => change(),
    coversView: true,
    isFull: false,
    isAlone: back === undefined,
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
      <Elsewhere name={key} />
    </section>
  );
}
