import type { Command, EditorState } from "prosemirror-state";
import type { ReactNode } from "react";
import { LinkIcon } from "../shared/icons";
import { isComposing, keyLabel } from "../shared/keys";
import { around, FORMATS, linkAt, type Format } from "./commands";
import { schema } from "./schema";

const icon = (path: string) => (
  <svg viewBox="0 0 16 16" aria-hidden>
    <path d={path} />
  </svg>
);

const ICONS: Record<keyof typeof FORMATS, ReactNode> = {
  strong: icon("M5 3.2h3.6a2.3 2.3 0 0 1 0 4.6H5Zm0 4.6h4.2a2.5 2.5 0 0 1 0 5H5Z"),
  em: icon("M7 3h4.5M4.5 13H9M9.5 3l-3 10"),
  underline: icon("M4.7 2.8V7a3.3 3.3 0 0 0 6.6 0V2.8M4 13.2h8"),
  strike: icon(
    "M11.2 4.6C10.7 3.5 9.6 3 8 3 6.2 3 5 3.8 5 5.2 5 6.7 6.4 7.4 8 8c1.7.6 3.2 1.2 3.2 2.8C11.2 12.2 9.9 13 8 13c-1.7 0-2.9-.6-3.3-1.8M2.5 8h11",
  ),
  code: icon("M5.5 4.5 2 8l3.5 3.5m5-7L14 8l-3.5 3.5"),
  heading: icon("M4 3v10m8-10v10M4 8h8"),
  bulletList: icon("M6.5 4.5h7m-7 3.5h7m-7 3.5h7M3 4.5h.1M3 8h.1M3 11.5h.1"),
  orderedList: icon(
    "M7 4.5h6.5M7 8h6.5M7 11.5h6.5M2.5 3.2l1-.5v3.6M2.4 9.7c.2-.9 1.9-.8 1.7.2-.1.7-1.7 1.7-1.7 2.4h1.8",
  ),
  taskList: icon("M8 4.5h5.5M8 11.5h5.5M2.5 4.3l1.2 1.2L6 3.2M2.7 9.7h3v3h-3Z"),
  blockquote: icon("M3 3v10M6.5 4.5h7m-7 3.5h7m-7 3.5h4"),
  codeBlock: icon("M2.5 2.7h11v10.6h-11ZM5 6l2 2-2 2m3.5.3H11"),
};

interface Props {
  state: EditorState;
  run: (command: Command) => void;
  onLink: () => void;
  focus: () => void;
}

/** Only visible while the user writes. The text keeps the focus. */
export function Toolbar({ state, run, onLink, focus }: Props) {
  const code = around(state.selection, schema.nodes.codeBlock);
  const setLanguage = (language: string) =>
    run((state, dispatch) => {
      dispatch?.(state.tr.setNodeAttribute(code!.pos, "language", language || null));
      return true;
    });

  return (
    <div className="editor-toolbar" role="toolbar" aria-label="Formatting">
      {code && (
        <input
          type="text"
          aria-label="Language of the code"
          placeholder="Language"
          spellCheck={false}
          value={code.node.attrs.language ?? ""}
          onChange={(event) => setLanguage(event.target.value)}
          onKeyDown={(event) => {
            if (isComposing(event.nativeEvent)) return;
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            focus();
          }}
        />
      )}
      {Object.entries<Format>(FORMATS).map(([id, format]) => (
        <Tool
          key={id}
          name={format.name}
          keys={format.key}
          isActive={format.isActive(state)}
          onClick={() => run(format.command)}
        >
          {ICONS[id as keyof typeof FORMATS]}
        </Tool>
      ))}
      <Tool name="Link" keys="mod+k" isActive={linkAt(state) !== undefined} onClick={onLink}>
        <LinkIcon />
      </Tool>
    </div>
  );
}

interface ToolProps {
  name: string;
  keys?: string;
  isActive: boolean;
  onClick: () => void;
  children: ReactNode;
}

const Tool = ({ name, keys, isActive, onClick, children }: ToolProps) => (
  <button
    type="button"
    className="icon-button"
    // Tab leads to the buttons below the text, every format also has a key or a shortcut.
    tabIndex={-1}
    aria-label={name}
    aria-pressed={isActive}
    data-tip={name}
    data-tip-key={keys && keyLabel(keys)}
    onMouseDown={(event) => event.preventDefault()}
    onClick={onClick}
  >
    {children}
  </button>
);
