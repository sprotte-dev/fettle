// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { Edit } from "../backend";
import type { ReactNode } from "react";
import { SESSION, useBackend } from "../testing";
import {
  announce,
  Memory,
  MemoryContext,
  saveEdit,
  saveEdits,
  useChanged,
  useEdited,
  useEditing,
} from "./saved";

useBackend();

test("tells nobody in another account about an edit, whose issue can have the same ID there", async () => {
  const account = SESSION.account!;
  const [own, other] = [vi.fn(), vi.fn()];
  renderHook(() => useEdited(account, own));
  renderHook(() => useEdited("me other.atlassian.net", other));

  const edit: Edit = { field: "summary", value: "Water the plants" };
  await saveEdit(account, "2", edit);
  expect(own).toHaveBeenCalledExactlyOnceWith("2", edit);
  expect(other).not.toHaveBeenCalled();
});

/** Renders the hook in the window of this account. Without one, outside of it. */
function renderIn(account: string | undefined, hook: () => void) {
  const memory = new Memory(account);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryContext value={memory}>{children}</MemoryContext>
  );
  renderHook(hook, { wrapper });
}

test("tells only the account that has changed, and everybody when it is not about one", async () => {
  const account = SESSION.account!;
  const [own, other, outside] = [vi.fn(), vi.fn(), vi.fn()];
  renderIn(account, () => useChanged(own));
  renderIn("me other.atlassian.net", () => useChanged(other));
  renderIn(undefined, () => useChanged(outside));

  await act(() => announce(account, "all"));
  expect([own, other, outside].map(({ mock }) => mock.calls.length)).toEqual([1, 0, 1]);
  await act(() => announce(null, "all"));
  expect([own, other, outside].map(({ mock }) => mock.calls.length)).toEqual([2, 1, 2]);
});

test("keeps an edit of one account away from the selected issues of another", async () => {
  const account = SESSION.account!;
  const [end, other] = [vi.fn(), vi.fn(() => () => {})];
  const own = vi.fn(() => end);
  renderIn(account, () => useEditing(own));
  renderIn("me other.atlassian.net", () => useEditing(other));

  await saveEdits(account, [{ id: "2", edit: { field: "summary", value: "Tea" } }]);
  expect(own).toHaveBeenCalledExactlyOnceWith(["2"]);
  expect(end).toHaveBeenCalledExactlyOnceWith(true);
  expect(other).not.toHaveBeenCalled();
});
