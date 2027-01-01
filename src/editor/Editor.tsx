// The text field for everything that Jira shows with formatting. It knows nothing about issues.
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import type { Person } from "../backend";
import { RichText, type AdfNode } from "../shared/RichText";
import { isBlank } from "./document";
import type { Pictures } from "./pictures";
import type { RichEditor } from "./RichEditor";
import "./Editor.css";

/** Whom the user can mention. */
export interface People {
  /** Stable across renders of the same project or issue. */
  scope?: string;
  /** Those who are there at once. */
  saved: () => Promise<Person[]>;
  /** Asks Jira for others. */
  find: (query: string) => Promise<Person[]>;
}

export interface EditorHandle {
  focus: () => void;
}

export interface EditorProps {
  ref?: Ref<EditorHandle>;
  label: string;
  placeholder?: string;
  value: AdfNode | null;
  /** `null` when the text is empty. */
  onChange: (value: AdfNode | null) => void;
  /** Without it, nobody can be mentioned. */
  people?: People;
  /** Without it, the page gets pasted pictures. */
  pictures?: Pictures;
  /** Cmd+Enter. */
  onSend: () => void;
  /** Esc. */
  onCancel: () => void;
  onBlur?: () => void;
  /** Puts the cursor behind the text when the editor appears. */
  takesFocus?: boolean;
  /** Where the user has clicked to open the editor, which puts the cursor there instead. */
  clicked?: { x: number; y: number };
  isReadOnly?: boolean;
  /** Shown instead of a text that would not stay as it is. */
  fallback?: ReactNode;
  /** Below the text, next to the toolbar. */
  children?: ReactNode;
}

let loaded: typeof RichEditor | undefined;

/** Most starts of the app need no editor, so it must not slow them down. */
export async function loadEditor() {
  loaded = (await import("./RichEditor")).RichEditor;
}

export function Editor(props: EditorProps) {
  const [Loaded, setLoaded] = useState(() => loaded);
  const placeholder = useRef<HTMLDivElement>(null);
  const [hadFocus, setHadFocus] = useState(false);
  useEffect(() => {
    if (Loaded) return;
    let isGone = false;
    void loadEditor().then(() => {
      if (isGone) return;
      setHadFocus(document.activeElement === placeholder.current);
      setLoaded(() => loaded);
    });
    return () => {
      isGone = true;
    };
  }, [Loaded]);
  useImperativeHandle(
    Loaded ? undefined : props.ref,
    () => ({ focus: () => placeholder.current?.focus() }),
    // The loaded editor takes over the ref.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [Loaded],
  );

  if (Loaded) return <Loaded {...props} takesFocus={props.takesFocus || hadFocus} />;
  const { label, value, children } = props;
  const empty = isBlank(value);
  return (
    <div className="editor">
      <div
        ref={placeholder}
        className="editor-text rich-text"
        role="textbox"
        aria-label={label}
        aria-busy
        tabIndex={0}
        data-placeholder={empty ? props.placeholder : undefined}
      >
        {value && !empty ? <RichText node={value} /> : <p>&nbsp;</p>}
      </div>
      <div className="editor-footer">{children}</div>
    </div>
  );
}
