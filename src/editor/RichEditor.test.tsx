// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { Person } from "../backend";
import { backend, plain, useBackend } from "../testing";
import type { People } from "./Editor";
import { RichEditor } from "./RichEditor";
import { doc, text } from "./testing";

useBackend();

const props = {
  label: "Description",
  onChange: () => {},
  onSend: () => {},
  onCancel: () => {},
  fallback: <p>Cannot edit</p>,
};
const field = () => screen.getByRole("textbox", { name: "Description" });

test("recovers from unsafe documents on mount and on later updates", () => {
  const invalid = <RichEditor {...props} value={{ type: "paragraph" }} />;
  const valid = <RichEditor {...props} value={plain("tea")} />;
  const { rerender } = render(invalid);
  screen.getByText("Cannot edit");
  rerender(valid);
  expect(field().textContent).toBe("tea");
  screen.getByRole("toolbar");
  rerender(invalid);
  screen.getByText("Cannot edit");
  expect(screen.queryByRole("toolbar")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  rerender(valid);
  expect(field().textContent).toBe("tea");
  expect(screen.queryByText("Cannot edit")).toBeNull();
});

test("keeps the language field focused while choosing an IME candidate", () => {
  render(<RichEditor {...props} value={doc({ type: "codeBlock", content: [text("a")] })} />);
  const language = screen.getByRole("textbox", { name: "Language of the code" });
  language.focus();
  expect(fireEvent.keyDown(language, { key: "Enter", keyCode: 229 })).toBe(true);
  expect(fireEvent.keyDown(language, { key: "Escape", isComposing: true })).toBe(true);
  expect(document.activeElement).toBe(language);
  fireEvent.keyDown(language, { key: "Enter" });
  expect(document.activeElement).toBe(field());
});

test("discards saved names and late replies when the mention provider changes", async () => {
  let answer!: (people: Person[]) => void;
  const late = new Promise<Person[]>((resolve) => (answer = resolve));
  const saved = vi
    .fn()
    .mockResolvedValueOnce([{ id: "1", name: "Sam" }])
    .mockReturnValue(late);
  const editor = (scope: string, load: People["saved"]) => (
    <RichEditor
      {...props}
      value={plain("@")}
      people={{ scope, saved: load, find: async () => [] }}
    />
  );
  const { rerender } = render(editor("first", saved));
  act(() => field().focus());
  await screen.findByRole("option", { name: "Sam" });
  rerender(editor("first", saved));
  expect(saved).toHaveBeenCalledTimes(1);
  act(() => field().blur());
  act(() => field().focus());
  expect(saved).toHaveBeenCalledTimes(2);
  rerender(editor("second", async () => [{ id: "2", name: "Pat" }]));
  expect(screen.queryByRole("option", { name: "Sam" })).toBeNull();
  await screen.findByRole("option", { name: "Pat" });
  await act(async () => answer([{ id: "3", name: "Late" }]));
  screen.getByRole("option", { name: "Pat" });
  expect(screen.queryByRole("option", { name: "Late" })).toBeNull();
});

test("repeats a Jira search in the new scope without showing the previous answer", async () => {
  const editor = (scope: string, name: string) => (
    <RichEditor
      {...props}
      value={plain("@s")}
      people={{ scope, saved: async () => [], find: async () => [{ id: scope, name }] }}
    />
  );
  const { rerender } = render(editor("first", "Sam"));
  act(() => field().focus());
  await screen.findByRole("option", { name: "Sam" });
  rerender(editor("second", "Sue"));
  expect(screen.queryByRole("option", { name: "Sam" })).toBeNull();
  await screen.findByRole("option", { name: "Sue" });
});

test("checks off a task with a click, but not in a text that is read-only", () => {
  const onChange = vi.fn();
  const task = {
    type: "taskItem",
    attrs: { localId: "a", state: "TODO" },
    content: [text("Boil")],
  };
  const value = doc({ type: "taskList", attrs: { localId: "b" }, content: [task] });
  const { rerender } = render(<RichEditor {...props} value={value} onChange={onChange} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Done" }));

  const checked = { ...task, attrs: { ...task.attrs, state: "DONE" } };
  const changed = doc({ type: "taskList", attrs: { localId: "b" }, content: [checked] });
  expect(onChange).toHaveBeenLastCalledWith(changed);

  onChange.mockClear();
  rerender(<RichEditor {...props} value={changed} onChange={onChange} isReadOnly />);
  const box = screen.getByRole<HTMLInputElement>("checkbox", { name: "Done" });
  fireEvent.click(box);
  expect(box.checked).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
});

test("changes and removes the language of code", () => {
  const onChange = vi.fn();
  const code = { type: "codeBlock", content: [text("a")] };
  render(<RichEditor {...props} value={doc(code)} onChange={onChange} />);
  const language = screen.getByRole("textbox", { name: "Language of the code" });

  fireEvent.change(language, { target: { value: "rust" } });
  expect(onChange).toHaveBeenLastCalledWith(doc({ ...code, attrs: { language: "rust" } }));
  fireEvent.change(language, { target: { value: "" } });
  expect(onChange).toHaveBeenLastCalledWith(doc(code));
});

test("opens a link only with Cmd, because a click puts the cursor there", () => {
  const link = { type: "link", attrs: { href: "https://example.com/tea" } };
  render(
    <RichEditor
      {...props}
      value={doc({ type: "paragraph", content: [{ ...text("tea"), marks: [link] }] })}
    />,
  );
  const shown = field().querySelector("a")!;

  expect(fireEvent.click(shown)).toBe(false);
  expect(backend.opened).toEqual([]);
  fireEvent.click(shown, { metaKey: true });
  expect(backend.opened).toEqual(["https://example.com/tea"]);
});
