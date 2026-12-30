// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { createRef, useImperativeHandle } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { EditorHandle, EditorProps } from "./Editor";
import { doc, text } from "./testing";

/** Lets the editor finish loading. */
let finish: () => void;

beforeEach(() => {
  // Every test starts like the app, before the editor was needed for the first time.
  vi.resetModules();
  const loading = new Promise<void>((resolve) => (finish = resolve));
  vi.doMock("./RichEditor", async () => {
    await loading;
    return { RichEditor: Loaded };
  });
});
afterEach(() => {
  cleanup();
  vi.doUnmock("./RichEditor");
});

const focusLoaded = vi.fn();

function Loaded({ label, takesFocus, ref }: EditorProps) {
  useImperativeHandle(ref, () => ({ focus: focusLoaded }));
  return <p>{`${label} is ready${takesFocus ? " with the focus" : ""}`}</p>;
}

async function open(props: Partial<EditorProps> = {}) {
  const { Editor } = await import("./Editor");
  return render(
    <Editor
      label="Notes"
      placeholder="Write something"
      value={null}
      onChange={() => {}}
      onSend={() => {}}
      onCancel={() => {}}
      {...props}
    />,
  );
}

const placeholder = () => screen.getByRole("textbox", { name: "Notes" });

test("shows the text while the editor loads", async () => {
  await open({
    value: doc({ type: "paragraph", content: [text("Mind the steam")] }),
    children: <button type="button">Save</button>,
  });
  expect(placeholder().textContent).toBe("Mind the steam");
  expect(placeholder().getAttribute("aria-busy")).toBe("true");
  expect(placeholder().dataset.placeholder).toBeUndefined();
  screen.getByRole("button", { name: "Save" });

  finish();
  await screen.findByText("Notes is ready");
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("hands the focus over to the loaded editor", async () => {
  const ref = createRef<EditorHandle>();
  await open({ ref });
  expect(placeholder().dataset.placeholder).toBe("Write something");
  ref.current!.focus();
  expect(document.activeElement).toBe(placeholder());

  finish();
  await screen.findByText("Notes is ready with the focus");
  ref.current!.focus();
  expect(focusLoaded).toHaveBeenCalledOnce();
});
